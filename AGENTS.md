# Working on this fork

This is the Plasma Bigscreen Suite fork of [shy1132/VacuumTube](https://github.com/shy1132/VacuumTube).
It merges upstream continuously. The fork's own code is the Bigscreen Bridge (see
`docs/bigscreen-bridge.md`); its tools, lint and coverage are in `bigscreen/tooling` and cover only
the fork's files. Leave upstream's files as they are unless a bridge hook needs a change there.

- Use conventional commit messages (`feat:`, `fix:`, `docs:` ...); they drive releases.
- Never mention Claude, Claude Code or Anthropic in commits, pull requests, code or docs. Do not add
  `Co-Authored-By` lines or "Generated with" lines.
- Third-party actions are pinned to a full commit SHA and run on node24.
- Reporting stays read-only: report jobs read and comment, they never change the repository.
