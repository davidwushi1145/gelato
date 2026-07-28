const PRIVATE_OR_SWAGGER_PATTERN = /(\b10(?:\.\d{1,3}){3}\b|\b172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}\b|\b192\.168(?:\.\d{1,3}){2}\b|\d+\/swagger)/i;
const URL_PATTERN = /https?:\/\/[^\s"']+/gi;
const ALLOWED_CONFIG_HOSTS = new Set(["example.invalid", "localhost", "127.0.0.1"]);
const LIVE_CONFIG_KEY_PATTERN = /(^|[_-])(base[_-]?url|endpoint|host|swagger|backend[_-]?url|api[_-]?url|weknora[_-]?url|live[_-]?url)$|^(baseUrl|backendUrl|apiUrl|weknoraUrl|liveUrl)$/i;
const SECRET_KEY_PATTERN = /(api[_-]?key|apiKey|authorization|bearer|token|secret|password)/i;
const BACKEND_TOPOLOGY_OR_SECRET_KEY_PATTERN = /(raw.*id|knowledge[_-]?base[_-]?id|knowledgeBaseId|kb[_-]?.*id|tag[_-]?id|tagId|api[_-]?key|apiKey|authorization|bearer|token|secret|password)/i;
const MODEL_FORBIDDEN_KEY_PATTERN = /(raw.*id|knowledge[_-]?base[_-]?id|knowledgeBaseId|kb[_-]?.*id|tag[_-]?id|tagId|api[_-]?key|apiKey|authorization|bearer|token|secret|password|subject_?id|subjectId|hadm_?id|hadmId|stay_?id|stayId|phi|patient[_-]?name|patientName|(?:^|[_-])mrn(?:$|[_-])|medical[_-]?record|medicalRecord|dob|date[_-]?of[_-]?birth|dateOfBirth|path traversal|local plan path)/i;
// §15 governance-lockdown: live literature/retraction/web-context backends introduce
// new host/token families. These are added as ANCHORED bare-host deny arms (\b word
// boundaries, never a greedy `host[^\s]*` tail — a greedy tail would eat the trailing
// DOI in a concatenated `<crossref-host>/works/10.1038/...` value). The Tavily key has
// a fixed `tvly-` prefix, so it is matched by a bounded `\btvly-[A-Za-z0-9_-]+\b` arm
// whose charset excludes `.`/`/`/space (so it cannot swallow an adjacent DOI). The
// deepxiv token has NO fixed prefix, so it is deliberately NOT regexed here (a bare
// pattern would false-positive on ordinary text); deepxiv secrecy relies on env-only
// config + the existing `bearer\s+...` arm + bare-host redaction below. Do NOT add a
// `crossref`/`doi`/`pmc` substring arm — that would clobber surviving DOI identifiers.
// The 10/8 private-IP arm is guarded by a `doi:`/`doi.org/` negative LOOKBEHIND (not a
// trailing-slash lookahead): a DOI shaped like an IP suffix (`doi:10.123.45.6/foo`) is
// spared, while a real private IP inside a URL/path (`http://10.0.0.1/admin`) is STILL
// redacted — a trailing-slash lookahead would have leaked the latter.
const MODEL_FORBIDDEN_VALUE_PATTERN = /((?<!doi:)(?<!doi\.org\/)\b10(?:\.\d{1,3}){3}\b|\b172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}\b|\b192\.168(?:\.\d{1,3}){2}\b|\d+\/swagger|ONCOLOOP_WEKNORA_API_KEY|(?:api[_-]?key|apiKey|token|secret|password)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|`[^`\r\n]*`|[^\s,;]+)|bearer\s+[a-z0-9._-]+|\bMRN(?:\s*[:#-]\s*|\s+)[A-Z0-9][A-Z0-9._:-]*\b|kb_[a-z0-9._:-]+|tag_[a-z0-9._:-]+|weknora_(?!controlled\b)[a-z0-9._:-]*|\bdata\.rag\.ac\.cn\b|\bapi\.crossref\.org\b|\beutils\.ncbi\.nlm\.nih\.gov\b|\bapi\.tavily\.com\b|\btvly-[a-z0-9_-]+\b)/gi;

export function isModelForbiddenKey(key: string): boolean {
  return MODEL_FORBIDDEN_KEY_PATTERN.test(key);
}

export function isBackendTopologyOrSecretKey(key: string): boolean {
  return BACKEND_TOPOLOGY_OR_SECRET_KEY_PATTERN.test(key);
}

export function isSecretLikeKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

export function isLiveConfigKey(key: string): boolean {
  return LIVE_CONFIG_KEY_PATTERN.test(key);
}

export function redactModelForbiddenString(value: string): string {
  return value.replace(MODEL_FORBIDDEN_VALUE_PATTERN, "[redacted]");
}

export function containsModelForbiddenString(value: string): boolean {
  return new RegExp(MODEL_FORBIDDEN_VALUE_PATTERN.source, "i").test(value);
}

export function containsDisallowedLiveConfigValue(value: string): boolean {
  if (PRIVATE_OR_SWAGGER_PATTERN.test(value)) return true;
  const urls = value.match(URL_PATTERN) ?? [];
  if (urls.some((candidate) => {
    try {
      return !ALLOWED_CONFIG_HOSTS.has(new URL(candidate).hostname.toLowerCase());
    } catch {
      return true;
    }
  })) return true;
  if (urls.length > 0) return false;
  const bareHost = value.trim().split(/\s+/)[0]?.split(/[/?#]/)[0]?.replace(/:\d+$/, "").toLowerCase();
  if (!bareHost || bareHost.startsWith("/") || bareHost.startsWith(".") || bareHost === "<weknora_base_url>") return false;
  return !ALLOWED_CONFIG_HOSTS.has(bareHost);
}

export function stripBackendTopology(value: unknown, visited: WeakSet<object> = new WeakSet<object>()): unknown {
  if (Array.isArray(value)) {
    if (visited.has(value)) return "[redacted circular reference]";
    visited.add(value);
    return value.map((item) => stripBackendTopology(item, visited));
  }
  if (!value || typeof value !== "object") return value;
  if (visited.has(value)) return "[redacted circular reference]";
  visited.add(value);
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isBackendTopologyOrSecretKey(key)) continue;
    out[key] = stripBackendTopology(child, visited);
  }
  return out;
}
