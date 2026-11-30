<div align="center">

# NEXO

**Context optimization for Claude Code**

Keeps long, repetitive command output out of Claude's context, without losing errors, stack traces or summaries.

[![Version](https://img.shields.io/badge/version-0.7.0-blue)](#whats-new-in-070)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-%E2%89%A5%202.1.330-8A2BE2)](https://code.claude.com/docs/en/plugins)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-orange)](LICENSE.md)

[English](#the-problem) · [Português (Brasil)](#português-brasil)

</div>

---

## The problem

A Maven, npm, pip, Gradle, pytest or `go test` run can print thousands of lines, and Claude reads all of them, although only a handful matter. NEXO steps in when such a command **succeeds**. Claude gets a short preview, and the full output stays on your machine:

- **What the preview keeps:** every error and stack trace, warnings within a budget, `file:line` locations and the final summary.
- **What it adds:** a note pointing to the full original, from which Claude can read any exact line range.

When there is nothing to save, NEXO adds nothing.

- **Local:** plain Node.js. No extra AI model, no network calls, no background service, no telemetry.
- **Conservative:** NEXO never touches source code, diffs, file reads, failed commands or anything that looks like a secret.
- **Recoverable:** the original stays available, line by line, for 7 days.

## Install

Inside Claude Code:

```
/plugin marketplace add nahhay/nexo
/plugin install nexo@nexo
```

Start a new session, or run `/reload-plugins`. That is all: no ZIP to download, no settings to edit, no npm install.

> **Requirements:** Claude Code **2.1.330 or later**, and **Node.js** on your `PATH`.

<details>
<summary><b>Update, disable, uninstall</b></summary>

**Update.** Third-party marketplaces do not auto-update unless you turn it on in `/plugin` → Marketplaces:

```
claude plugin marketplace update nexo
claude plugin update nexo@nexo
```

Check the installed version with `claude plugin list`.

**Disable without uninstalling:**

```
claude plugin disable nexo@nexo
```

To turn the hooks off for a single session, set `NEXO_DISABLE_HOOKS=1`.

**Uninstall:**

```
claude plugin uninstall nexo@nexo
claude plugin marketplace remove nexo
```

This stops NEXO's hooks, tools and panel. Your data stays until you delete it:
- `~/.nexo` (archived originals, counters, local event log);
- a `.nexo/` folder in each indexed project.

To remove it, run `node "<plugin folder>/scripts/nexo.mjs" clear` **before** uninstalling (see [CLI](#cli) to find the folder). Then delete those folders.

</details>

## Features

| | |
|---|---|
| **Log compaction** | Build, test and install logs: npm, pip, Gradle, pytest, Maven Surefire, `go test -v`, cargo, TAP, timestamped and level-prefixed logs. Full causal blocks are kept (Java, Python, .NET). If too many critical lines exist, the original is kept. |
| **Exact recovery** | `recover_output` returns exact lines of the archived original. |
| **Identifier location** | Mention `HotelService` or `calcularFrete` and Claude gets one line with the exact file and line before it searches. Only exact, unambiguous matches, once per file per session. |
| **Symbol navigation** | `symbol_lookup` returns a definition's position, signature, exact body or a file map. With several candidates it lists all of them and never guesses. |
| **`/nexo` panel** | Real usage per turn, estimated cost, compactions, recent activity and on/off controls |
| **Extras** | Optional read cache (off by default), `/nexo:auditar` to audit your `CLAUDE.md` and skills, a local CLI and an optional status line |

**When output is compacted.** Output from Bash and PowerShell only, and only when **all** of these hold:
- it has at least 5,000 characters;
- the command succeeded, and stderr has nothing relevant;
- it is not a source inspection (`cat`, `grep`, `git diff`, …);
- at least 55% of the lines look like log lines;
- no credential pattern appears;
- the preview, including the recovery note, is at least 20% smaller.

## Using `/nexo`

Type `/nexo` to open the panel beside the chat. The interface is in Brazilian Portuguese.

| Tab | What you get |
|---|---|
| **Resumo** | Real usage reported by Claude Code (input, cache, output), estimated cost, compactions, and text reduction in *estimated units, not tokens*. A button measures NEXO's own fixed context cost. |
| **Atividade** | What NEXO did and why it left outputs untouched. Commands and paths are never shown. |
| **Controle** | Mode (Somente medir, Avisar, Assistir, Rigoroso), plus switches for compaction, identifier location, LSP routing, Grep paging, read cache and archiving |
| **Auditoria** | Size and duplicate check of your `CLAUDE.md` and skills |
| **Otimizar** | Rebuild the local index. "Compactar conversa agora" asks Claude Code to compact the conversation, which **uses tokens**. |

Day to day you do not need the panel: NEXO works on its own. Claude calls `recover_output` and `symbol_lookup` by itself when needed. They are deferred tools, so they only enter the context when used.

### CLI

The CLI lives in the installed plugin folder. Find the folder first.

**PowerShell:**

```powershell
$nexo = (claude plugin list --json | Out-String | ConvertFrom-Json) | ForEach-Object { $_ } | Where-Object { $_.id -eq 'nexo@nexo' } | Select-Object -First 1 -ExpandProperty installPath
```

**Bash/zsh:**

```bash
nexo="$(claude plugin list --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).find(p=>p.id==="nexo@nexo").installPath))')"
```

Then run `node "$nexo/scripts/nexo.mjs" <command>`:

| Command | What it does |
|---|---|
| `help` | List all commands |
| `uso --ultima .` | **Real** token usage of the latest session in this folder, from the transcript (aggregates only) |
| `compress <file>` | Preview a compaction; nothing is changed |
| `report` | Local compaction statistics |
| `diagnostics` | Why large outputs were not compacted |
| `index` / `search <term>` | Build or query the local symbol index |
| `clear` | Delete NEXO's local data |

**Optional status line** (context %, tokens, 5-hour and 7-day quota). It is off by default; preview first, then apply:

```
node "$nexo/scripts/setup-statusline.mjs"
node "$nexo/scripts/setup-statusline.mjs" --apply
```

- **`--apply`:** changes only the `statusLine` entry of `~/.claude/settings.json`, after a backup.
- **Existing status line:** it is replaced only with `--replace`.
- **After an update:** run `--apply --replace` again.

## Results

NEXO's development repository has a reproducible test suite, a local benchmark and a real A/B harness. These results come from them:

| Evidence | Result |
|---|---|
| Automated tests (Windows 10, Node.js 26) | **174/174 pass**, plus 6/6 panel tests inside the Claude Code engine and 6/6 known-failure scenarios |
| Install from a marketplace (isolated configuration) | Add, install, update, uninstall and remove verified. Nothing stays enabled afterwards. |
| Local benchmark, 12 scripted scenarios | 83,879 characters of log output removed, 100 added, 0 of 8 critical lines lost |
| Real Claude Code A/B: 153 runs, Sonnet, 17 tasks × 3 repetitions, with vs. without NEXO | **5.17% lower estimated cost** with NEXO (95% CI 4.05–6.25%), same task success (51/51) |

**How to read the A/B:**
- **Version:** it measured NEXO **0.6.4**. The compaction code is byte-identical in 0.7.0.
- **Cost:** it is Claude Code's own estimate, not an invoice.
- **Where the saving comes from:** almost all of it comes from one long Maven run (−53%). Without that task, the difference was 0.10%.
- **What to expect:** savings when your sessions produce long, successful build or test logs, and little otherwise.

### One practical test — Java bug fixing (NEXO 0.7.0)

Two independent copies of the same three-class Java project, with identical logic bugs, were given to Claude Code. Both runs fixed all reported issues.

| Metric | Without NEXO | With NEXO |
|---|---:|---:|
| Estimated API-equivalent cost | US$ 0.43 | US$ 0.39 |
| Output tokens | ~9,500 | 7,998 |
| Execution time | ~71 s | ~90 s |
| Bug fixes | Completed | Completed |

**Observed difference: 9.3% lower estimated cost with NEXO.** This was a single-pair comparison, not a controlled multi-run benchmark; results may vary. The NEXO run took longer.

## Requirements, compatibility and limitations

| Platform | Status |
|---|---|
| Windows 10 (PowerShell, Git Bash) · Claude Code 2.1.330–2.1.331 · Node.js 26 | **Tested** |
| Linux, macOS | **Not tested yet** |

**Limitations:**
- **Estimated units are not tokens.** Real tokens and cost come only from Claude Code (panel *Resumo*, CLI `uso`).
- **Failed commands are never compacted:** Claude Code's `PostToolUseFailure` hook cannot replace output.
- **Only Bash/PowerShell output is compacted.** Read, Grep, MCP and web tools pass through untouched.
- **Outputs above ~30 KB are not compacted:** Claude Code already saves those to a file.
- **Recovery has a cost:** recovering an omitted line takes an extra tool call.
- **Secret detection is heuristic:** when in doubt, the original is kept.
- **Symbol index:** Kotlin `fun` and Rust functions with lifetimes are not indexed, and block ends are heuristic.

## Privacy and license

**Privacy.** NEXO makes no network requests and sends nothing anywhere.

| Where | What |
|---|---|
| `~/.nexo/` | Archived originals for 7 days (max 40 files / 20 MiB), counters, and an event log with **metadata only**: no prompts, commands, paths or output |
| `<project>/.nexo/index.json` | File and symbol names with line numbers, **never source code**. Add `.nexo/` to your `.gitignore`. |
| `~/.claude/settings.json` | Changed only if you run the status line setup with `--apply` |

- **Secrets:** files that look like secrets (`.env`, `credentials*`, `id_rsa`, …) are never indexed. Outputs with a credential pattern are neither compacted nor archived.
- **Security issues:** report them privately in this repository's **Security** tab → *Report a vulnerability*.

**License.** NEXO is licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE.md)**. It is source-available, not open source.

```
Required Notice: Copyright 2026 Nathaly Alencar (https://github.com/nahhay)
```

- **Noncommercial use:** free, as the license defines it (personal use, research, education, and the noncommercial organizations it lists).
- **Commercial use:** needs a separate license from the author. No commercial offer has been published yet. To ask, open an issue titled "Commercial license inquiry".
- **If you share NEXO:** include the license and the `Required Notice` line. The license does not require you to send changes back.
- **The name "NEXO":** not licensed. Forks must use another name.

## What's new in 0.7.0

- **Installation:** available from GitHub as `nexo@nexo`.
- **License:** PolyForm Noncommercial 1.0.0.
- **Manifests:** English metadata and a minimum Claude Code version.
- **Unchanged:** compaction, recovery, hooks and panel, all identical to 0.6.6.
- **0.6.6 fix:** Java methods with multi-line parameters are now indexed, and `return new X(...)` is no longer taken as a definition.

## Contributing and author

**Contributing.** Bug reports and ideas are welcome in [issues](https://github.com/nahhay/nexo/issues). Please use fictitious data, never secrets, private code or full logs. Code from third parties cannot be merged until a Contributor License Agreement (CLA) is in place.

**Author.** Created by **Nathaly Alencar** · [github.com/nahhay](https://github.com/nahhay)

---

## Português (Brasil)

**NEXO: otimização de contexto para o Claude Code.**

Logs de Maven, npm, pip, Gradle, pytest ou `go test` podem ter milhares de linhas, e o Claude lê todas. Quando o comando **dá certo**, o NEXO entrega ao Claude uma prévia curta, e o original completo fica guardado no seu computador:

- **A prévia mantém:** erros, pilhas, avisos dentro de um limite, `arquivo:linha` e o resumo final.
- **O original:** o Claude pode ler qualquer trecho exato dele depois, por 7 dias.

O NEXO roda localmente em Node.js, sem rede, sem outro modelo de IA e sem telemetria.

**Instalação**, no Claude Code:

```
/plugin marketplace add nahhay/nexo
/plugin install nexo@nexo
```

Abra uma nova sessão e digite `/nexo` para abrir o painel (abas Resumo, Atividade, Controle, Auditoria e Otimizar).

**Requisitos:**
- Claude Code 2.1.330 ou superior;
- Node.js no `PATH`.

**Atualizar:**

```
claude plugin marketplace update nexo
claude plugin update nexo@nexo
```

**Desinstalar:**

```
claude plugin uninstall nexo@nexo
claude plugin marketplace remove nexo
```

Os dados locais (`~/.nexo` e as pastas `.nexo/` dos projetos) ficam até você apagá-los. Use `nexo.mjs clear` antes de desinstalar (veja [CLI](#cli)).

**Funcionalidades:**
- compactação de logs, com recuperação exata do original;
- localização de identificadores citados no pedido;
- navegação por símbolos (`symbol_lookup`);
- painel `/nexo`, com uso real e controles;
- extras: cache de leitura opcional, auditoria de `CLAUDE.md`, CLI local e barra de status opcional.

**Resultados:**
- **Testes:** 174/174 na suíte de desenvolvimento (Windows 10).
- **A/B real:** na versão **0.6.4** (153 execuções, Sonnet), o custo estimado foi 5,17% menor, com a mesma qualidade. Quase tudo veio de uma tarefa Maven longa; sem ela, a diferença foi de 0,10%.

### Um dos testes práticos — Correção de código Java (NEXO 0.7.0)

Em duas cópias independentes do mesmo projeto Java, com três classes e erros idênticos, o Claude Code corrigiu todos os problemas nas duas execuções.

| Métrica | Sem NEXO | Com NEXO |
|---|---:|---:|
| Custo API equivalente estimado | US$ 0,43 | US$ 0,39 |
| Tokens de saída | ~9.500 | 7.998 |
| Tempo de execução | ~71 s | ~90 s |
| Correções | Concluídas | Concluídas |

**Diferença observada: 9,3% menos custo estimado com NEXO.** Foi uma comparação inicial de duas execuções, não um benchmark com múltiplas repetições; os resultados podem variar. A execução com NEXO levou mais tempo.

**Compatibilidade:**
- testado no Windows 10;
- Linux e macOS ainda não foram testados.

**Limitações:**
- unidades estimadas não são tokens;
- comandos que falham não são compactados;
- só saídas de Bash e PowerShell são tratadas.

**Privacidade:**
- nada sai do seu computador;
- o índice do projeto guarda só nomes e números de linha, nunca código-fonte.

**Licença:** [PolyForm Noncommercial 1.0.0](LICENSE.md).
- O uso não comercial é gratuito.
- O uso comercial exige licença separada da autora.
- Ao compartilhar, inclua a licença e o `Required Notice`.
- A licença não obriga ninguém a devolver modificações.

Criado por **Nathaly Alencar** · [github.com/nahhay](https://github.com/nahhay)
