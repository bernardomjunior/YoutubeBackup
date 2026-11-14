# Rules

These rules apply to every shell: Bash (including Git Bash on Windows) and PowerShell.

- Run only one command per tool call. Never chain or batch multiple commands.
  - Bash: no `&&`, `||`, `;`, `&`, subshells like `(cd x && y)`, or multi-line command sequences.
  - PowerShell: no `;`, `&&`, `||`, script blocks that run several commands, or multi-line command sequences.
- Never change file contents with scripts or shell tools. Use the Edit/Write tools instead.
  - Bash: no `sed`, `awk`, `perl -i`, `tee`, or `echo`/`cat`/`printf` redirects (`>`, `>>`, heredocs into files).
  - PowerShell: no `Set-Content`, `Add-Content`, `Out-File`, `Clear-Content`, `New-Item -Value`, `>`/`>>`
    redirects, or `(Get-Content f) -replace ... | Set-Content f`.
