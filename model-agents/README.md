# Model Agents

Run `/context` in Pi's terminal to inspect the instructions, skills, slash commands, and tools associated with the active model. Use `/context AGENTS` to narrow the list to instruction files. Select an item and press **Enter** to read its source; press **Esc** to go back.

To give one model different global instructions, put an `AGENTS.md` at `~/.pi/agent/model-agents/<provider>/<model>/AGENTS.md`. If a provider or model ID contains `/`, use `%2F` in that directory name. The profile replaces the global agent-directory instructions for that model, not the project instructions. If there's no matching profile, Pi uses the usual instructions.

**What you'll see:** The picker heading shows the active `provider/model` and counts for AGENTS files, skills, and resource commands. `/context AGENTS` lets you confirm which instruction files will be used on the next turn.
