#!/usr/bin/env python3
import os
import re
import shlex
import subprocess
import tempfile
from pathlib import Path

NGINX_DUMP = Path("/usr/sbin/nginx")
NGINX_ROOT = Path("/etc/nginx").resolve()
DOMAIN = os.environ.get("REGIONAL2_DOMAIN", "cmsmaju.my.id")


def structure_only(text):
    chars = list(text)
    quote = None
    escaped = False
    comment = False
    for index, char in enumerate(text):
        if comment:
            if char == "\n":
                comment = False
            else:
                chars[index] = " "
            continue
        if quote:
            chars[index] = " "
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
            continue
        if char in ("'", '"'):
            chars[index] = " "
            quote = char
        elif char == "#":
            chars[index] = " "
            comment = True
    return "".join(chars)


def strip_comments(text):
    chars = list(text)
    quote = None
    escaped = False
    comment = False
    for index, char in enumerate(text):
        if comment:
            if char == "\n":
                comment = False
            else:
                chars[index] = " "
            continue
        if quote:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
            continue
        if char in ("'", '"'):
            quote = char
        elif char == "#":
            chars[index] = " "
            comment = True
    return "".join(chars)


def matching_brace(structure, opening):
    depth = 1
    for index in range(opening + 1, len(structure)):
        if structure[index] == "{":
            depth += 1
        elif structure[index] == "}":
            depth -= 1
            if depth == 0:
                return index
    raise ValueError("Unclosed block in active Nginx configuration.")


def direct_children(text, structure, opening, closing):
    start = opening + 1
    index = start
    while index < closing:
        char = structure[index]
        if char == ";":
            value = text[start:index].strip()
            if value:
                yield value, None, None
            start = index + 1
        elif char == "{":
            header = text[start:index].strip()
            end = matching_brace(structure, index)
            if header:
                yield header, index, end
            start = end + 1
            index = end
        index += 1


def tokens(directive):
    return shlex.split(strip_comments(directive), comments=False)


def active_config_files():
    result = subprocess.run(
        [str(NGINX_DUMP), "-T"],
        text=True,
        capture_output=True,
        check=True,
    )
    files = []
    for line in (result.stdout + result.stderr).splitlines():
        match = re.match(r"^# configuration file (.+):\s*$", line)
        if not match:
            continue
        candidate = Path(match.group(1)).resolve()
        try:
            candidate.relative_to(NGINX_ROOT)
        except ValueError:
            continue
        if candidate.is_file() and candidate not in files:
            files.append(candidate)
    return files


def is_tls_server(directives):
    names = []
    listeners = []
    for directive, _, _ in directives:
        parts = tokens(directive)
        if len(parts) < 2:
            continue
        if parts[0] == "server_name":
            names.extend(parts[1:])
        elif parts[0] == "listen":
            listeners.append(parts[1])
    return DOMAIN in names and any(re.search(r"(?::|\])?443$", value) for value in listeners)


def location_state(text, structure, opening, closing):
    has_prefix = False
    has_redirect = False
    for directive, child_open, child_close in direct_children(text, structure, opening, closing):
        parts = tokens(directive)
        if len(parts) < 2 or parts[0] != "location" or child_open is None:
            continue
        if parts[-1] == "/regional2/":
            has_prefix = True
            nested = list(direct_children(text, structure, child_open, child_close))
            proxy = [
                tokens(value)[1:]
                for value, _, _ in nested
                if tokens(value) and tokens(value)[0] == "proxy_pass"
            ]
            if ["http://127.0.0.1:3011/"] not in proxy:
                raise ValueError("Existing /regional2/ location does not proxy to the Regional 02 service.")
        if parts[1:] == ["=", "/regional2"]:
            has_redirect = True
            nested = [tokens(value) for value, _, _ in direct_children(text, structure, child_open, child_close)]
            if ["return", "301", "/regional2/"] not in nested:
                raise ValueError("Existing /regional2 redirect is not configured as expected.")
    return has_prefix, has_redirect


def route_additions(has_prefix, has_redirect, indent):
    child_indent = indent + "    "
    lines = []
    if not has_redirect:
        lines.extend([
            f"{child_indent}location = /regional2 {{",
            f"{child_indent}    return 301 /regional2/;",
            f"{child_indent}}}",
            "",
        ])
    if not has_prefix:
        lines.extend([
            f"{child_indent}location /regional2/ {{",
            f"{child_indent}    proxy_pass http://127.0.0.1:3011/;",
            f"{child_indent}    proxy_http_version 1.1;",
            f"{child_indent}    proxy_set_header Host $host;",
            f"{child_indent}    proxy_set_header X-Real-IP $remote_addr;",
            f"{child_indent}    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
            f"{child_indent}    proxy_set_header X-Forwarded-Proto $scheme;",
            f"{child_indent}}}",
            "",
        ])
    return "\n" + "\n".join(lines) + indent


def install_atomic(path, content, original_stat):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as temporary:
        temporary.write(content)
        temp_path = Path(temporary.name)
    os.chmod(temp_path, original_stat.st_mode & 0o7777)
    os.chown(temp_path, original_stat.st_uid, original_stat.st_gid)
    os.replace(temp_path, path)


def configure():
    files = active_config_files()
    changes = {}
    matching_servers = 0

    for path in files:
        original = path.read_text()
        structure = structure_only(original)
        file_changes = []
        for match in re.finditer(r"\bserver\s*\{", structure):
            opening = structure.find("{", match.start(), match.end())
            closing = matching_brace(structure, opening)
            if not is_tls_server(list(direct_children(original, structure, opening, closing))):
                continue
            matching_servers += 1
            has_prefix, has_redirect = location_state(original, structure, opening, closing)
            if has_prefix and has_redirect:
                continue
            line_start = original.rfind("\n", 0, match.start()) + 1
            indent = re.match(r"[ \t]*", original[line_start:match.start()]).group(0)
            addition = route_additions(has_prefix, has_redirect, indent)
            file_changes.append((closing, addition))
        if file_changes:
            updated = original
            for closing, addition in sorted(file_changes, reverse=True):
                updated = updated[:closing] + addition + updated[closing:]
            changes[path] = (original, updated, path.stat())

    if not matching_servers:
        raise RuntimeError(f"No active TLS server block found for {DOMAIN}; Nginx was not changed.")

    try:
        for path, (_, updated, original_stat) in changes.items():
            install_atomic(path, updated, original_stat)
        subprocess.run([str(NGINX_DUMP), "-t"], check=True, capture_output=True, text=True)
        subprocess.run(["/usr/bin/systemctl", "reload", "nginx"], check=True, capture_output=True, text=True)
    except Exception:
        for path, (original, _, original_stat) in changes.items():
            install_atomic(path, original, original_stat)
        subprocess.run([str(NGINX_DUMP), "-t"], check=False, capture_output=True, text=True)
        raise

    print(f"Route HTTPS Regional 02 dikonfigurasi pada {matching_servers} server block.")


if __name__ == "__main__":
    try:
        configure()
    except (OSError, ValueError, subprocess.CalledProcessError, RuntimeError) as error:
        detail = error.stderr.strip() if isinstance(error, subprocess.CalledProcessError) and error.stderr else str(error)
        raise SystemExit(f"Gagal menyiapkan route Nginx Regional 02: {detail}") from error
