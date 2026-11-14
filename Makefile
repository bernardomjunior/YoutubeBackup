SCRIPTS := server/scripts
LINUX_SCRIPTS := $(SCRIPTS)/linux
WINDOWS_SCRIPTS := $(SCRIPTS)/windows
EXTENSION_DIR := firefoxExtension
EXTENSION_ZIP := $(HOME)/Downloads/firefoxExtension.zip

.PHONY: help install uninstall restart logs logs-all test token zip-extension

# Default target: list the available commands
help:
	@echo "make install        Install yt-dlp, build the server and register the background service"
	@echo "make uninstall      Stop and remove the background service and the local yt-dlp"
	@echo "make restart        Rebuild and restart the service"
	@echo "make logs           Follow the service log from now on"
	@echo "make logs-all       Show the whole service log"
	@echo "make test           Build the server and run its tests"
	@echo "make token          Share a secret token between the server and the extension"
	@echo "make zip-extension  Zip the Firefox extension to ~/Downloads"

# Build the server and run its tests
test:
	npm --prefix server test

ifeq ($(OS),Windows_NT)
# Windows: the PowerShell scripts, and a scheduled task instead of the systemd service.
# install.ps1 and restart.ps1 make the token and the extension zip themselves.
PS := powershell -NoProfile -ExecutionPolicy Bypass -File

install:
	$(PS) $(WINDOWS_SCRIPTS)/install.ps1

uninstall:
	$(PS) $(WINDOWS_SCRIPTS)/uninstall.ps1

restart:
	$(PS) $(WINDOWS_SCRIPTS)/restart.ps1

logs:
	$(PS) $(WINDOWS_SCRIPTS)/logs.ps1

logs-all:
	$(PS) $(WINDOWS_SCRIPTS)/logs.ps1 -All

token:
	$(PS) $(WINDOWS_SCRIPTS)/token.ps1

zip-extension: token
	$(PS) $(WINDOWS_SCRIPTS)/zip-extension.ps1

else
# Install yt-dlp, build the server and register the systemd service (after making sure a token
# exists and zipping the extension with it)
install: token zip-extension
	$(LINUX_SCRIPTS)/install.sh

# Stop and remove the systemd service and the local yt-dlp
uninstall:
	$(LINUX_SCRIPTS)/uninstall.sh

# Rebuild the server and restart the service (after making sure a token exists and zipping the
# extension with it)
restart: token zip-extension
	$(LINUX_SCRIPTS)/restart.sh

# Follow the service log from now on
logs:
	$(LINUX_SCRIPTS)/logs.sh

# Show the whole service log
logs-all:
	$(LINUX_SCRIPTS)/logs.sh --all

# Create the extension token (or reuse it) in server/.env and firefoxExtension/token.js
token:
	$(LINUX_SCRIPTS)/token.sh

# Zip the extension with its files at the zip root, replacing any old zip. The token comes first,
# so the zip always holds token.js
zip-extension: token
	rm -f $(EXTENSION_ZIP)
	cd $(EXTENSION_DIR) && zip -r $(EXTENSION_ZIP) .
endif
