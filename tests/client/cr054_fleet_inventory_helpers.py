"""The fleet inventory helpers other modules import: the client table and
the AST readers of a client's verb registration. Holds no `TestCase` and no
test.
"""

import ast

from tests.client import TEST_INSTALL_CLIENTS
from tests.client.fleet_client_table import client_files

CLIENTS_DIR = TEST_INSTALL_CLIENTS

#: Every client stack -> its script, from the fleet's one client table.
CLIENT_FILES = client_files()


def _defined_function_names(path):
    """Every FunctionDef/AsyncFunctionDef name defined anywhere in `path`
    (top-level or nested), via ast.parse -- returns a dict name -> occurrence
    count so a caller can also detect an accidental duplicate top-level def."""
    tree = ast.parse(path.read_text(), filename=str(path))
    counts = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            counts[node.name] = counts.get(node.name, 0) + 1
    return counts


def _add_parser_verb_names(path):
    """Every string literal a file passes as the FIRST positional argument of
    an `add_parser(...)` call -- the verb names that file registers. Read from
    the AST rather than by grep, so a name inside a docstring or a help string
    can never be mistaken for a registration."""
    names = set()
    for node in ast.walk(ast.parse(path.read_text())):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not (isinstance(func, ast.Attribute) and func.attr == "add_parser"):
            continue
        if node.args and isinstance(node.args[0], ast.Constant) \
                and isinstance(node.args[0].value, str):
            names.add(node.args[0].value)
    return names


def _single_verb_registrar_delegator(path, registrar):
    """The delegator a file hands a SHARED one-verb registrar
    (`add_next_verb(...)`, `add_cr_depends_verb(...)`), read from the call's
    second positional argument. A one-verb registrar takes a plain callable
    where `add_roadmap_verbs` takes a verb-name -> delegator dict -- the
    registration a client owns is still exactly this one name, read from the
    AST rather than by grep."""
    for node in ast.walk(ast.parse(path.read_text())):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not (isinstance(func, ast.Attribute) and func.attr == registrar):
            continue
        if len(node.args) >= 2 and isinstance(node.args[1], ast.Name):
            return node.args[1].id
    return None
