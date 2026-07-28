# WeKnora integration

WeKnora is an optional external retrieval backend. Gelato does not redistribute
its documentation, screenshots, Swagger files, generated code, or server.
Consult the [official WeKnora repository](https://github.com/Tencent/WeKnora)
for current installation, API, security, and license information.

## Configuration

Use `GELATO_KW_RAG_BACKEND=weknora` and inject backend configuration through
the host. The supported ambient settings are:

- `GELATO_WEKNORA_BASE_URL`
- `GELATO_WEKNORA_API_KEY`
- `GELATO_WEKNORA_DEFAULT_KB_ID`
- `GELATO_WEKNORA_TIMEOUT_MS`
- `GELATO_WEKNORA_SOURCE_BINDINGS_FILE`

Equivalent `ONCOLOOP_*` settings are deprecated fallbacks in the v0.1 preview.
The source-bindings file is host-owned JSON mapping a governed source identity
to the configured backend resource. It must not contain patient data and should
be access-controlled separately from the repository.

Gelato treats retrieved content as untrusted. The adapter requires provenance,
applies policy and allowlist checks, and does not infer that a WeKnora result is
clinically valid, current, or locally applicable. Keep network access disabled
unless an integration test explicitly requires it.
