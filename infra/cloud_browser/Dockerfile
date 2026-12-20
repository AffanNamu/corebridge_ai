# ARO Cloud Browser: ARO's cloud computer (infra/cloud_browser/handler.py). One headless Chromium through Playwright
# MCP, driven by ARO Bridge in its cloud mode. Small on purpose so a worker starts quickly: it runs only when ARO sends
# a session, and the endpoint keeps no worker waiting. Build from the repository root:
#   docker build -f infra/cloud_browser/Dockerfile .
FROM python:3.12-slim-bookworm

ARG NODE_VERSION=22.11.0
ARG PLAYWRIGHT_MCP_VERSION=0.0.86

ENV DEBIAN_FRONTEND=noninteractive PIP_NO_CACHE_DIR=1 PYTHONUNBUFFERED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers PATH=/opt/node/bin:$PATH \
    NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false DO_NOT_TRACK=1

RUN set -eux; apt-get update; apt-get install -y --no-install-recommends ca-certificates curl xz-utils; \
    cd /tmp; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz"; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"; \
    grep " node-v${NODE_VERSION}-linux-x64.tar.xz\$" SHASUMS256.txt | sha256sum -c -; \
    mkdir -p /opt/node; tar -xJf "node-v${NODE_VERSION}-linux-x64.tar.xz" -C /opt/node --strip-components=1; \
    rm -f node-v*.tar.xz SHASUMS256.txt; node --version; \
    pip install --root-user-action=ignore runpod==1.12.0

# Playwright MCP (Apache-2.0) at the same version the bridge's `add browser` uses, with the browser build it expects
# and the system libraries it needs. Fonts for pages in any script.
RUN set -eux; mkdir -p /opt/pwmcp; \
    npm install --prefix /opt/pwmcp --no-audit --omit=dev "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}"; \
    node /opt/pwmcp/node_modules/playwright-core/cli.js install-deps chromium; \
    node /opt/pwmcp/node_modules/@playwright/mcp/cli.js install-browser chrome-for-testing; \
    apt-get install -y --no-install-recommends fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji; \
    rm -rf /var/lib/apt/lists/*; chmod -R a+rX /opt/pw-browsers /opt/pwmcp

COPY tools/aro-bridge/aro-bridge.mjs /opt/aro-bridge/aro-bridge.mjs
COPY infra/cloud_browser/handler.py infra/cloud_browser/selftest.mjs /opt/aro-cloud/

# The browser runs as an ordinary user, never root.
RUN useradd -m browser && chmod -R a+rX /opt/aro-bridge /opt/aro-cloud
USER browser
WORKDIR /home/browser

CMD ["python", "-u", "/opt/aro-cloud/handler.py"]
