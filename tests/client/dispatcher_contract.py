"""The contract between a dispatcher and Crucible, read from its own file.

`docs/CONTRACT-dispatcher-and-crucible.md` is the one statement of the
commands a dispatcher runs (§5), what to be careful of until 1.2.0 (§6) and
the cases each side tests (§9). The suites that hold Crucible to it read it
from there, so that a command, a field or a row changed in the contract fails
the test that holds it, and that test names the contract.

Not a test module: it holds no `TestCase`.

What is read:

- `commands()`: §5's table, one `Command` per row: its verb, and the flags it
  must have and may have, as `Item`s. An item is one flag, or several that
  stand for one another (`` `--agent` or `--session` ``), with the values a
  flag takes when the row lists them (`` `--state working`, `blocked` or
  `done` ``), or a phrase in words (`first spend`), which the suite maps to
  flags itself and fails on when it does not know it.
- `roles()`: the roles §5 lists as those of today.
- `clock_skew_minutes()`: how far ahead of the board's clock a time may be.
- `common_flags()`: the flags §5's prose says every command, or the session
  commands and `quota`, take (`--project-dir`, `--report`).
- `rule(lead)`: the words of the bullet of §5's prose whose bold lead is
  `lead` (`**A refusal's exit:**`), its wrapped lines joined.
- `warning(if_text)`: the row of §6 whose first cell is `if_text`.
- `case(number)`: the row of §9's table numbered `number`.
- `row(table, verb)`: the row of `verb` in `commands()`, failing in words that
  name the contract when the table has none.
- `given_value(verb, argv, flag)`: the value a call made from `verb`'s row
  gives `flag`, failing in words that name the contract when the row no
  longer lists it.
- `row_flags(command)`: every flag a row stands for, its phrases in words
  read as flags (`PHRASES`), with the flags §5's prose says it takes too
  (`--project-dir`, and `--report` for `REPORT_VERBS`).
"""

import re
from dataclasses import dataclass, field
from pathlib import Path

from tests.client.session_verbs_harness import SPEND_FLAGS

REPO_ROOT = Path(__file__).resolve().parents[2]

#: The contract's file, and how the suites name it in a failure.
CONTRACT = REPO_ROOT / "docs" / "CONTRACT-dispatcher-and-crucible.md"
CONTRACT_NAME = "docs/CONTRACT-dispatcher-and-crucible.md"

#: The session commands and `quota`, which §5's prose says also take their
#: report whole as JSON with `--report -`.
REPORT_VERBS = ("session-start", "session-state", "session-spend", "session-end", "quota")

#: The token flags: "tokens by kind".
TOKEN_FLAGS = tuple(flag for flag, path in SPEND_FLAGS if path[:2] == ("spend", "tokens"))

#: What each phrase in words of §5's table stands for, as flags.
PHRASES = {
    "first spend": tuple(flag for flag, _ in SPEND_FLAGS),
    "last spend": tuple(flag for flag, _ in SPEND_FLAGS),
    "at least one figure": tuple(flag for flag, _ in SPEND_FLAGS),
    "tokens by kind": TOKEN_FLAGS,
    "several windows as JSON": ("--report",),
}

_NUMBER_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
                 "seven": 7, "eight": 8, "nine": 9, "ten": 10}


class ContractUnreadable(AssertionError):
    """The contract's file does not hold what a suite reads from it."""


@dataclass(frozen=True)
class Item:
    """One entry of a §5 cell: flags that stand for one another, the values
    the flag takes when listed, or a phrase in words."""

    flags: tuple = ()
    values: tuple = ()
    phrase: str = ""


@dataclass
class Command:
    verb: str
    must: list = field(default_factory=list)
    may: list = field(default_factory=list)
    when: str = ""

    def flags(self):
        """Every flag the row names, must and may, in its order."""
        named = []
        for item in self.must + self.may:
            for flag in item.flags:
                if flag not in named:
                    named.append(flag)
        return named

    def phrases(self):
        return [item.phrase for item in self.must + self.may if item.phrase]


def text():
    try:
        return CONTRACT.read_text(encoding="utf-8")
    except OSError as exc:
        raise ContractUnreadable(f"the contract {CONTRACT_NAME} cannot be read: {exc}") from exc


def section(number):
    """The text of section `number`, from its heading to the next one."""
    match = re.search(rf"^## {number} .*?$(.*?)(?=^## |\Z)", text(), re.M | re.S)
    if match is None:
        raise ContractUnreadable(f"{CONTRACT_NAME} has no section {number}")
    return match.group(1)


def _table(section_text):
    """The rows of the first table of `section_text`, each a list of cells,
    the header and its rule left out."""
    rows = []
    for line in section_text.splitlines():
        line = line.strip()
        if not line.startswith("|"):
            if rows:
                break
            continue
        rows.append([cell.strip() for cell in line.strip("|").split("|")])
    if len(rows) < 3:
        raise ContractUnreadable(f"{CONTRACT_NAME}: a section holds no table")
    return rows[2:]


def _items(cell):
    """The `Item`s of one §5 cell."""
    items = []
    for part in [p.strip() for p in cell.split(", ") if p.strip()]:
        part = re.sub(r"\s*\([^)]*\)", "", part).strip()
        quoted = re.findall(r"`([^`]*)`", part)
        if not quoted:
            items.append(Item(phrase=part))
            continue
        flags = tuple(q.split()[0] for q in quoted if q.startswith("--"))
        values = tuple(q.split(None, 1)[1] for q in quoted
                       if q.startswith("--") and len(q.split()) > 1
                       and not q.split(None, 1)[1].startswith("<"))
        bare = tuple(q for q in quoted if not q.startswith("--"))
        if not flags and bare and items and items[-1].values:
            last = items.pop()
            items.append(Item(flags=last.flags, values=last.values + bare))
            continue
        if not flags:
            raise ContractUnreadable(f"{CONTRACT_NAME} §5: cannot read {part!r}")
        items.append(Item(flags=flags, values=values + bare))
    return items


def commands():
    """§5's table: `{verb: Command}`, in the table's order."""
    found = {}
    for row in _table(section(5)):
        if len(row) != 4:
            raise ContractUnreadable(f"{CONTRACT_NAME} §5: a row of {len(row)} cells: {row!r}")
        when, command, must, may = row
        verb = re.fullmatch(r"`<client> ([a-z-]+)`", command)
        if verb is None:
            raise ContractUnreadable(f"{CONTRACT_NAME} §5: cannot read the command {command!r}")
        found[verb.group(1)] = Command(verb.group(1), _items(must), _items(may), when)
    return found


def row(table, verb):
    """The row of `verb` in `table` (`commands()`); a command the table no
    longer has fails in words that name the contract, never a bare
    `KeyError`."""
    if verb not in table:
        raise ContractUnreadable(
            f"{CONTRACT_NAME} §5 has no row for `<client> {verb}`: its commands are "
            f"{', '.join(table) or 'none'}; the test that holds it changes with the contract")
    return table[verb]


def given_value(verb, argv, flag):
    """The value `argv`, a call made from `verb`'s row as `--flag value`
    pairs, gives `flag`. A flag the row no longer lists fails in words that
    name the contract, never a bare `KeyError`."""
    given = dict(zip(argv[::2], argv[1::2], strict=True))
    if flag not in given:
        raise ContractUnreadable(
            f"{CONTRACT_NAME} §5's row for `<client> {verb}` no longer lists `{flag}`: the "
            f"call made from it gives {', '.join(given) or 'no flag'}; the test that holds "
            "it changes with the contract")
    return given[flag]


def row_flags(command):
    """Every flag `command`'s row stands for, in its order: the flags it
    names, the flags its phrases stand for, `--project-dir`, which §5's prose
    says every command takes, and `--report` for `REPORT_VERBS`. A phrase
    `PHRASES` does not know fails, naming the contract."""
    flags = list(command.flags())
    for phrase in command.phrases():
        if phrase not in PHRASES:
            raise ContractUnreadable(
                f"{CONTRACT_NAME} §5's row for `{command.verb}` names {phrase!r}, which the "
                "suites cannot read as flags: change them with the contract")
        flags += [f for f in PHRASES[phrase] if f not in flags]
    flags += [f for f in ("--project-dir",) if f not in flags]
    if command.verb in REPORT_VERBS and "--report" not in flags:
        flags.append("--report")
    return flags


def roles():
    """The roles of today, as §5 lists them."""
    match = re.search(r"\*\*Roles today:\*\*\s*(.+?)\.\s*$", section(5), re.M)
    if match is None:
        raise ContractUnreadable(f"{CONTRACT_NAME} §5 lists no roles of today")
    return tuple(role.strip() for role in match.group(1).split(","))


def clock_skew_minutes():
    """How many minutes ahead of the board's clock §5 lets a time be."""
    match = re.search(r"no more than (\w+) minutes ahead of the board's clock", section(5))
    if match is None:
        raise ContractUnreadable(f"{CONTRACT_NAME} §5 states no bound on a time ahead")
    word = match.group(1)
    return int(word) if word.isdigit() else _NUMBER_WORDS[word]


def common_flags():
    """The flags §5's prose, outside its table, says the commands take."""
    prose = "\n".join(line for line in section(5).splitlines()
                      if not line.strip().startswith("|"))
    return tuple(dict.fromkeys(re.findall(r"`(--[a-z-]+)", prose)))


def rule(lead):
    """The words after the bold lead `lead` of a bullet of §5's prose, its
    wrapped lines joined by one space."""
    bullets = []
    for line in section(5).splitlines():
        if line.startswith("- "):
            bullets.append(line[2:].strip())
        elif line.startswith("  ") and bullets and line.strip():
            bullets[-1] += " " + line.strip()
        elif not line.strip() and bullets:
            bullets.append("")
    for bullet in bullets:
        match = re.fullmatch(r"\*\*(.+?)\*\*\s*(.*)", bullet)
        if match and match.group(1).rstrip(":") == lead.rstrip(":"):
            return match.group(2).strip()
    raise ContractUnreadable(
        f"{CONTRACT_NAME} §5 has no rule '{lead}': the test that holds it changes with the "
        "contract")


def warning(if_text):
    """§6's row for `if_text`: `{"if", "today", "so"}`."""
    for row in _table(section(6)):
        if row[0] == if_text:
            return {"if": row[0], "today": row[1], "so": row[2]}
    raise ContractUnreadable(
        f"{CONTRACT_NAME} §6 has no row 'If the dispatcher {if_text}': the test that "
        "holds it changes with the contract")


def case(number):
    """§9's case `number`: `{"case", "shows"}`."""
    for row in _table(section(9)):
        if row[0] == str(number):
            return {"case": row[1], "shows": row[2]}
    raise ContractUnreadable(f"{CONTRACT_NAME} §9 has no case {number}")


__all__ = ["CONTRACT", "CONTRACT_NAME", "Command", "ContractUnreadable", "Item", "PHRASES",
           "REPORT_VERBS", "TOKEN_FLAGS", "case", "clock_skew_minutes", "commands",
           "common_flags", "given_value", "roles", "row", "row_flags", "rule", "section",
           "text", "warning"]
