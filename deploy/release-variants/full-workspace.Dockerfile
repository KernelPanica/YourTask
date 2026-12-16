ARG BASE_IMAGE
FROM ${BASE_IMAGE}
LABEL org.opencontainers.image.title="YourTask" net.yws.installation-variant="full-workspace"
ENV YWS_INSTALL_VARIANT=full-workspace
ENV YOURTASK_AUTH_PROVIDER=yourspace
COPY deploy/release-variants/full-workspace.json /opt/yourworkspace/release-variant.json
