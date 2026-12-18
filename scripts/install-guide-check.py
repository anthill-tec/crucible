"""Check the README's install guide against the project's own CLI parser.

Usage: python3 install-guide-check.py <repo-root> <readme>

In each `<!-- install-guide:NAME -->` ... `<!-- /install-guide:NAME -->`
region of <readme>, every line of a fenced shell block whose program is
`crucible-axi` is parsed by `crucible_axi.cli`'s own parser, imported from
<repo-root>. A command is parsed, never run. Commands of other tools are not
checked. A missing README, or one with no marked region, has nothing to check.

Exit 0 when every command parses. Otherwise print one line per refused command
on stdout, `<region>: <command>: <the parser's complaint>`, and exit 1.
"""

from __future__ import annotations

import contextlib
import io
import os
import re
import shlex
import sys

PROGRAM = "crucible-axi"
REGION_OPEN = re.compile(r"^\s*<!--\s*install-guide:(?P<name>[^\s>]+)\s*-->\s*$")
REGION_CLOSE = re.compile(r"^\s*<!--\s*/install-guide:(?P<name>[^\s>]+)\s*-->\s*$")
FENCE = re.compile(r"^\s*(```|~~~)\s*(?P<info>[\w+-]*)")
SHELL_INFOS = {"", "sh", "bash", "shell", "console", "zsh"}
COMMAND_SEPARATORS = {"|", "||", "&&", ";", "&"}
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")


def region_shell_lines(text: str) -> list[tuple[str, str]]:
    """Each (region name, shell line) inside a marked region's shell blocks.
    A trailing backslash joins a line with the next."""
    found: list[tuple[str, str]] = []
    region: str | None = None
    fence: str | None = None
    in_shell = False
    pending = ""
    for raw in text.splitlines():
        if fence is None:
            opened = REGION_OPEN.match(raw)
            if opened:
                region = opened.group("name")
                continue
            closed = REGION_CLOSE.match(raw)
            if closed and closed.group("name") == region:
                region = None
                continue
            fenced = FENCE.match(raw)
            if fenced:
                fence = fenced.group(1)
                in_shell = fenced.group("info").lower() in SHELL_INFOS
            continue
        if raw.strip().startswith(fence):
            fence = None
            pending = ""
            continue
        if region is None or not in_shell:
            continue
        line = raw.rstrip()
        if line.endswith("\\"):
            pending += line[:-1] + " "
            continue
        found.append((region, (pending + line).strip()))
        pending = ""
    return found


def crucible_axi_argv(line: str) -> list[list[str]]:
    """The argument lists of every `crucible-axi` command on a shell line."""
    if line.startswith("$ "):
        line = line[2:]
    lexer = shlex.shlex(line, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    lexer.commenters = "#"
    try:
        tokens = list(lexer)
    except ValueError:
        return []
    commands: list[list[str]] = []
    current: list[str] = []
    for token in tokens + [";"]:
        if token in COMMAND_SEPARATORS:
            while current and ASSIGNMENT.match(current[0]):
                current.pop(0)
            if current and os.path.basename(current[0]) == PROGRAM:
                commands.append(current[1:])
            current = []
        else:
            current.append(token)
    return commands


def refusal(parser, argv: list[str]) -> str | None:
    """The parser's complaint about argv, or None when it accepts it."""
    stderr = io.StringIO()
    try:
        with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(io.StringIO()):
            parser.parse_args(argv)
    except SystemExit as exc:
        if exc.code not in (0, None):
            lines = [ln for ln in stderr.getvalue().splitlines() if ln.strip()]
            return lines[-1] if lines else f"refused with exit {exc.code}"
    return None


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: install-guide-check.py <repo-root> <readme>", file=sys.stderr)
        return 2
    root, readme = argv
    if not os.path.isfile(readme):
        return 0
    with open(readme, encoding="utf-8") as fh:
        lines = region_shell_lines(fh.read())
    checks = [(name, args) for name, line in lines for args in crucible_axi_argv(line)]
    if not checks:
        return 0

    sys.path.insert(0, root)
    from crucible_axi import cli

    parser = cli._build_parser()
    refused = 0
    for name, args in checks:
        complaint = refusal(parser, args)
        if complaint is not None:
            refused += 1
            print(f"{name}: {shlex.join([PROGRAM, *args])}: {complaint}")
    return 1 if refused else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
