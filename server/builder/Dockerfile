# ── Stage 1: extract Kaniko executor from its distroless image ───────────────
# The official Kaniko image is distroless, you cannot install packages on it.
# We copy only the /kaniko directory into a normal Ubuntu base.
FROM gcr.io/kaniko-project/executor:latest AS kaniko

# ── Stage 2: the actual builder image ────────────────────────────────────────
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive

# Base tools
RUN apt-get update && apt-get install -y \
    git \
    curl \
    python3 \
    python3-pip \
    ca-certificates \
    unzip \
    jq \
    musl-tools \
    && rm -rf /var/lib/apt/lists/*

# Rust toolchain (for native pre-compilation of Rust apps before Kaniko packaging)
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | \
    sh -s -- -y --default-toolchain 1.88.0 --profile minimal --no-modify-path && \
    rustup target add x86_64-unknown-linux-musl

# AWS CLI v2
RUN curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscliv2.zip \
    && unzip -q /tmp/awscliv2.zip -d /tmp \
    && /tmp/aws/install \
    && rm -rf /tmp/aws /tmp/awscliv2.zip

# Kaniko executor (Ubuntu already provides SSL certs via ca-certificates package)
COPY --from=kaniko /kaniko /kaniko

# PATH for kaniko executor
ENV PATH="/kaniko:${PATH}"

# symplax-post = the system curl, used for post-build log/complete callbacks.
# On a SUCCESSFUL build Kaniko rewrites / to match the built image, wiping
# /usr/lib (libcurl.so.4) and /lib64 (the dynamic linker) that curl needs, so a
# bare copy in /kaniko survives as a file but fails at runtime with "libcurl.so.4:
# cannot open shared object file" (rc=127) and the deploy is never signaled.
# Bundle curl + ALL its shared libs + the dynamic linker into /kaniko (the one
# tree Kaniko preserves); entrypoint invokes it through the preserved linker.
RUN cp /usr/bin/curl /kaniko/symplax-post && chmod +x /kaniko/symplax-post && \
    mkdir -p /kaniko/postlibs && \
    cp -L $(ldd /usr/bin/curl | grep -oE '/[^[:space:]]+\.so[.0-9]*') /kaniko/postlibs/ && \
    cp -L /lib64/ld-linux-x86-64.so.2 /kaniko/postlibs/

# Entrypoint script
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENTRYPOINT ["/entrypoint.sh"]
