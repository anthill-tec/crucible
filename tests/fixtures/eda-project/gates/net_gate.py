"""The fixture's gate script: the `.py` file an `eda-gate` entry names.

Declared by no entry of the committed `crucible.toml`: a case that needs an
`eda-gate` entry declares it in its own copy, naming this file. A case that
runs a gate script writes the script its outcome needs into its own copy.
"""

NET = ("U1", "R1")

if __name__ == "__main__":
    print(f"the net joins {' to '.join(NET)}")
