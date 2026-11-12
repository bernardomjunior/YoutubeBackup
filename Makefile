SCRIPTS := server/scripts
EXTENSION_DIR := firefoxExtension
EXTENSION_ZIP := $(HOME)/Downloads/firefoxExtension.zip

.PHONY: help install uninstall restart logs logs-all test token zip-extension

# Default target: list the available commands
help:
	@echo "make install        Install yt-dlp, build the server and register the systemd service"
	@echo "make uninstall      Stop and remove the systemd service and the local yt-dlp"
	@echo "make restart        Rebuild and restart the service"
	@echo "make logs           Follow the service log from now on"
	@echo "make logs-all       Show the whole service log"
	@echo "make test           Build the server and run its tests"
	@echo "make token          Share a secret token between the server and the extension"
	@echo "make zip-extension  Zip the Firefox extension to ~/Downloads"

# Install yt-dlp, build the server and register the systemd service (after making sure a token
# exists and zipping the extension with it)
install: token zip-extension
	$(SCRIPTS)/install.sh

# Stop and remove the systemd service and the local yt-dlp
uninstall:
	$(SCRIPTS)/uninstall.sh

# Rebuild the server and restart the service (after making sure a token exists and zipping the
# extension with it)
restart: token zip-extension
	$(SCRIPTS)/restart.sh

# Follow the service log from now on
logs:
	$(SCRIPTS)/logs.sh

# Show the whole service log
logs-all:
	$(SCRIPTS)/logs.sh --all

# Build the server and run its tests
test:
	npm --prefix server test

# Create the extension token (or reuse it) in server/.env and firefoxExtension/token.js
token:
	$(SCRIPTS)/token.sh

# Zip the extension with its files at the zip root, replacing any old zip. The token comes first,
# so the zip always holds token.js
zip-extension: token
	rm -f $(EXTENSION_ZIP)
	cd $(EXTENSION_DIR) && zip -r $(EXTENSION_ZIP) .
