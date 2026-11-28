FROM alpine:3.21
ARG TARGETARCH
ARG KUBECTL_VERSION=v1.37.2
RUN apk add --no-cache bash openssh-client age tar gzip tzdata coreutils curl \
    && curl -fsSL "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${TARGETARCH}/kubectl" -o /tmp/kubectl \
    && curl -fsSL "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${TARGETARCH}/kubectl.sha256" -o /tmp/kubectl.sha256 \
    && echo "$(cat /tmp/kubectl.sha256)  /tmp/kubectl" | sha256sum -c - \
    && install -m 0755 /tmp/kubectl /usr/local/bin/kubectl \
    && rm /tmp/kubectl /tmp/kubectl.sha256 \
    && addgroup -g 1000 backup && adduser -D -u 1000 -G backup backup
COPY scripts/backup-solo.sh /usr/local/bin/backup-solo.sh
RUN chmod 0755 /usr/local/bin/backup-solo.sh
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/backup-solo.sh"]
