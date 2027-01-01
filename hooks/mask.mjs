// Keys, tokens and passwords in a text, hidden before the text goes into the chat index.
// Shapes with a fixed start, a private key block, a login in a URL, and a value beside a name such as API_KEY.
// Every repeat that can start anywhere has an upper bound: a text may be megabytes with no space in it.
const HIDDEN = '[key hidden]'
// Raise it when a rule below changes: the next fill then goes over the text that is already in the index.
export const RULES = 1
const SHAPES = [
  /-----BEGIN [A-Z ]{0,20}PRIVATE KEY(?: BLOCK)?-----(?:\\+[nr]|[\s\w+/=]){40,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z]{30,}|[sr]k_(?:live|test)_\w{10,}|ATATT3[\w=-]{20,})/g,
  /\b(?:sk|rk|pk|whsec|wsk|gsk|xai|sm|re|r8|csk|pplx|nvapi|tvly|fc|jina|dop_v1|shpat|lin_api|ntn|secret|cfut|cfat|apify_api)[-_](?=[\w-]{0,80}\d)[\w-]{20,}/g,
  /\bxox[abeprs]-[\w-]{10,}/g,
  /\b(?:AIza[\w-]{35}|GOCSPX-[\w-]{16,}|ya29\.[\w-]{20,}|1\/\/0[\w-]{30,}|AQ\.[\w-]{30,})/g,
  /\beyJ[\w-]{10,}\.[\w-]{10,}(?:\.[\w-]{5,})?/g,
]
const IN_URL = /(\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s@/:"'`]{0,100}:)([^\s@/"'`$<{]{3,300})(?=@)/gi
const BEARER = /\b(bearer|basic)(\s+)([\w+/=.~-]{20,})/gi
// API_KEY=…, "client_secret": "…", --password …: a value of 12 or more with a digit and a letter, not a variable or a path
const NAMED = /((?:api[_-]?key|secret|token|passw(?:or)?d|passphrase|credential|private[_-]?key|access[_-]?key|auth(?!or))[\w-]{0,20}\\{0,3}["']?\s{0,2}(?:[:=]|=>)\s{0,2}\\{0,3}["']?)([^\s"'`,;<>(){}$\\]{12,})/gi
// PCX_KEY=… and ?clientkey=…: too short a name to trust with a colon or a space
const KEY_IS = /((?:\b[A-Z][A-Z0-9_]{0,40}_KEY|\bclient_?key)=["']?)([\w+/=.~-]{16,})/g
const isKey = v => /\d/.test(v) && /[a-z]/i.test(v) && !/[/.]{1}[a-z]+[/.]|^(?:process|env|os)\.|^\[|^\d{4}-\d\d-\d\d/i.test(v)
const hide = (all, name, value) => (isKey(value) ? name + HIDDEN : all)

export const mask = text => {
  let t = text
  for (const re of SHAPES) t = t.replace(re, HIDDEN)
  return t
    .replace(IN_URL, `$1${HIDDEN}`)
    .replace(BEARER, `$1$2${HIDDEN}`)
    .replace(NAMED, hide)
    .replace(KEY_IS, hide)
}
