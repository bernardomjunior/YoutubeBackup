SCRIPTS := server/scripts
EXTENSION_DIR := firefoxExtension
EXTENSION_ZIP := $(HOME)/Downloads/firefoxExtension.zip

.PHONY: help install uninstall restart test zip-extension

# Default target: list the available commands
help:
	@echo "make install        Install yt-dlp, build the server and register the systemd service"
	@echo "make uninstall      Stop and remove the systemd service and the local yt-dlp"
	@echo "make restart        Rebuild and restart the service"
	@echo "make test           Build the server and run its tests"
	@echo "make zip-extension  Zip the Firefox extension to ~/Downloads"

# Install yt-dlp, build the server and register the systemd service
install:
	$(SCRIPTS)/install.sh

# Stop and remove the systemd service and the local yt-dlp
uninstall:
	$(SCRIPTS)/uninstall.sh

# Rebuild the server and restart the service
restart:
	$(SCRIPTS)/restart.sh

# Build the server and run its tests
test:
	npm --prefix server test

# Zip the extension with its files at the zip root, replacing any old zip
zip-extension:
	rm -f $(EXTENSION_ZIP)
	cd $(EXTENSION_DIR) && zip -r $(EXTENSION_ZIP) .
