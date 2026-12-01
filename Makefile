.PHONY: start preview test build release-check plugins

start: preview

preview:
	npm run preview

test:
	npm test

build:
	npm run build

release-check:
	npm run release:check

# Reinstall the plugin copies Claude Code and agy run (see AGENTS.md).
plugins:
	npm run setup -- --claude --agy
