FROM alpine:3.22 AS dataset
RUN apk add --no-cache git ca-certificates
RUN git init /source && \
    git -C /source fetch --depth=1 https://github.com/isc-chlangle/sc-developer-contest-setup.git 90f15b90705043aab2cd79092db925acc3604a62 && \
    git -C /source checkout --detach FETCH_HEAD && \
    test "$(git -C /source rev-parse HEAD)" = 90f15b90705043aab2cd79092db925acc3604a62

FROM containers.intersystems.com/intersystems/supplychainorchestrator-community@sha256:b3f81d4a530251b9ed937125599b5f9c1fbde8f9b965b1a9f2098ec1febf6197
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3 curl && \
    rm -rf /var/lib/apt/lists/* && \
    install -d -m 0770 -o irisowner -g "$(id -gn irisowner)" /proof/durable /proof/runtime
COPY --from=dataset /source/dataset /opt/rushproof/dataset
COPY operator /opt/rushproof/operator
COPY rushproof /opt/rushproof/rushproof
COPY sco /opt/rushproof/sco
COPY scripts /opt/rushproof/scripts
RUN sed -i 's/\r$//' /opt/rushproof/scripts/sco_after_start.sh && \
    chmod -R a+rX /opt/rushproof && \
    chmod 0755 /opt/rushproof/scripts/sco_after_start.sh
ENV ISC_DATA_DIRECTORY=/proof/durable IS50_SCO_IN_CONTAINER=intersystems-50 PYTHONDONTWRITEBYTECODE=1
USER irisowner
RUN test -r /opt/rushproof/scripts/compose_run.py && test -r /opt/rushproof/operator/monday.html
CMD ["--after", "/opt/rushproof/scripts/sco_after_start.sh"]
