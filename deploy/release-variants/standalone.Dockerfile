ARG BASE_IMAGE
FROM ${BASE_IMAGE}
LABEL org.opencontainers.image.title="YourTask" net.yws.installation-variant="standalone"
ENV YWS_INSTALL_VARIANT=standalone
ENV YOURTASK_AUTH_PROVIDER=external
COPY deploy/release-variants/standalone.json /opt/yourworkspace/release-variant.json
