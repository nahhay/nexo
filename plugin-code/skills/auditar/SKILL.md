---
name: auditar
description: Auditoria local de instruções (CLAUDE.md, skills) e métricas do Nexo, sob pedido.
disable-model-invocation: true
---
# Nexo — Auditoria local

Se for apropriado e houver acesso a projeto e Node.js:
1. Rode `node "${CLAUDE_PLUGIN_ROOT}/scripts/nexo.mjs" audit .` para estimar tamanho de arquivos de instruções (não é startup real).
2. Para repositórios grandes, rode `node "${CLAUDE_PLUGIN_ROOT}/scripts/nexo.mjs" index .` e busque por símbolo com `search <termo> .`.
3. Verifique métricas locais de saídas resumidas com `node "${CLAUDE_PLUGIN_ROOT}/scripts/nexo.mjs" report`.
4. Nunca arquive, apague, resuma instrucões ou altere CLAUDE.md sem revisão e autorização explícita do usuário.
5. No Claude Code, hooks PostToolUse podem resumir saídas Bash longas, mas a saída original deve continuar recuperável no caminho indicado.
6. Estatísticas do Nexo são estimativas de texto omitido. Para tokens oficiais de contexto, quando disponíveis, prefira os campos oficiais da status line do Claude Code.
