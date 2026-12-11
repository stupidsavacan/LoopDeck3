# 旧サーバーから新サーバーへ教材をコピーする（合言葉はPowerShellの入力欄で尋ねる）
$env:FROM_URL = 'https://loopdeck3-sync-20261022.salmon1124.chatgpt.site'
$env:TO_URL = 'https://sync.loopdeck3.workers.dev'
function Read-Phrase([string]$label) {
  $secure = Read-Host -Prompt $label -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
$env:FROM_PASSPHRASE = Read-Phrase '旧サーバー（ChatGPT Sites）の合言葉'
$env:TO_PASSPHRASE = Read-Phrase '新サーバー（Cloudflare）の合言葉'
try {
  node "$PSScriptRoot\migrate-sync.mjs" @args
} finally {
  Remove-Item Env:FROM_PASSPHRASE, Env:TO_PASSPHRASE -ErrorAction SilentlyContinue
}
