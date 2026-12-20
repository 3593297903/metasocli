[CmdletBinding()]
param([ValidateRange(1,8)][int]$TestWorkers = 2,
      [ValidatePattern('^tests/[a-z0-9-]+\.test\.ts$')][string[]]$TestFiles = @())

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$nodePath = (Get-Command node.exe).Source
$npmPath = Join-Path (Split-Path -Parent $nodePath) 'node_modules/npm/bin/npm-cli.js'
if (-not (Test-Path -LiteralPath $npmPath)) { throw 'Cannot locate npm next to the selected Node runtime' }
$registry = (& $nodePath $npmPath config get registry | Select-Object -Last 1).Trim()
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('metasocli-package-' + [guid]::NewGuid().ToString('N'))
$sourceRoot = Join-Path $testRoot 'source'
$prefix = Join-Path $testRoot 'prefix'
$cache = Join-Path $projectRoot '.npm-cache'
$originalLocation = Get-Location
$savedEnvironment = @{}
foreach ($name in @('PATH','USERPROFILE','HOME','APPDATA','LOCALAPPDATA','CODEX_HOME','METASO_RUNTIME_DIR','METASO_TEST_EVIDENCE_DIR','METASO_API_KEY','METASOCLI_IMAGE_API_KEY','METASOCLI_YICIYUANG_VIDEO_API_KEY','METASOCLI_YINGMAN_VIDEO_API_KEY','METASOCLI_NZT_VIDEO_API_KEY','METASOCLI_ZHIYING_VIDEO_API_KEY')) { $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
function Invoke-Npm([string[]]$Arguments) {
  & $nodePath $npmPath @Arguments --registry $registry
  if ($LASTEXITCODE -ne 0) { throw "npm failed: $($Arguments[0])" }
}
try {
  New-Item -ItemType Directory -Path $sourceRoot,$prefix,(Join-Path $testRoot 'home'),(Join-Path $testRoot 'appdata') | Out-Null
  foreach ($dir in @('src','tests','skills','docs','examples','scripts')) { Copy-Item -LiteralPath (Join-Path $projectRoot $dir) -Destination $sourceRoot -Recurse }
  foreach ($file in @('package.json','package-lock.json','tsconfig.json','vitest.config.mjs','README.md','.npmrc')) { Copy-Item -LiteralPath (Join-Path $projectRoot $file) -Destination $sourceRoot }
  # The source tests follow these three relative links. Never copy user Skills or package .agents.
  foreach ($entry in @('metasoclitk','metasocli-video-prompts','metasocli-video-prompts-旁白')) {
    $shim = ".agents/skills/$entry/SKILL.md"
    $target = Join-Path $sourceRoot $shim
    New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $projectRoot $shim) -Destination $target
  }
  # Keep the isolated PATH minimal while supporting the offline Python validator and PowerShell CLI tests.
  $toolDirs = @((Split-Path -Parent $nodePath), (Join-Path $env:SystemRoot 'System32'))
  foreach ($tool in @('python.exe','pwsh.exe')) {
    $toolDirs += Split-Path -Parent (Get-Command $tool -CommandType Application | Select-Object -First 1).Source
  }
  $env:PATH = ($toolDirs | Select-Object -Unique) -join ';'
  $env:USERPROFILE = Join-Path $testRoot 'home'
  $env:HOME = $env:USERPROFILE
  $env:APPDATA = Join-Path $testRoot 'appdata'
  $env:LOCALAPPDATA = Join-Path $testRoot 'local'
  $env:CODEX_HOME = Join-Path $testRoot 'codex'
  $env:METASO_RUNTIME_DIR = Join-Path $testRoot 'runtime'
  $env:METASO_TEST_EVIDENCE_DIR = Join-Path $testRoot 'evidence'
  foreach ($key in $savedEnvironment.Keys) {
    if ($key -like '*_API_KEY') { [Environment]::SetEnvironmentVariable($key,$null,'Process') }
  }
  if (Get-Command story2libtv,libtv -ErrorAction SilentlyContinue) { throw 'Old CLI unexpectedly visible in isolated PATH' }
  Set-Location -LiteralPath $sourceRoot
  Invoke-Npm @('ci','--offline','--ignore-scripts','--cache',$cache)
  Invoke-Npm @('run','build')
  # Bound offline test workers independently of image/video generation concurrency.
  if ($TestFiles.Count) { Write-Output "Targeted package retest: $($TestFiles -join ' ')" }
  & $nodePath $npmPath test -- ("--maxWorkers=" + $TestWorkers) @TestFiles
  $testExit = $LASTEXITCODE
  # Keep independent artifact and ownership checks running after an unrelated test failure.
  $packText = & $nodePath $npmPath pack --offline --ignore-scripts --json --cache $cache
  if ($LASTEXITCODE -ne 0) { throw 'npm pack failed' }
  $pack = ($packText -join "`n" | ConvertFrom-Json)[0]
  $tarball = Join-Path $sourceRoot $pack.filename
  if ($pack.files.path | Where-Object { $_ -match '(^|/)(\.work|\.local|\.handoff|node_modules|\.metasocli|\.env|outputs|metasocli\.yaml|[^/]*-credentials\.json)(/|$)' }) { throw 'Private/development files included in package' }
  $skillFiles = @($pack.files.path | Where-Object { $_ -match '^skills/[^/]+/SKILL.md$' })
  # Keep the isolated Windows PowerShell 5.1 run independent of the source-file code page.
  $narrationSkill = 'metasocli-video-prompts-' + [string][char]0x65C1 + [string][char]0x767D
  $expectedSkills = @('metasocli','metasocli-video-prompts',$narrationSkill,'metasocli-prompt-engine','metasocli-reference-images','metasoclitk','ycy480sd2','ycy720sd2','yiciyuang2','yingman2','ym2','ym2s','nzt2','nzt-wan3','zy26l1','zy26l3','zy25l1','zy25l2')
  if ($skillFiles.Count -ne $expectedSkills.Count) { throw 'Bundled Skill count differs from the expected entries' }
  foreach ($skill in $expectedSkills) {
    if ($pack.files.path -notcontains "skills/$skill/SKILL.md") { throw "Missing bundled Skill: $skill" }
  }
  foreach ($skill in @('zy26l1','zy26l3','zy25l1','zy25l2')) {
    if ($pack.files.path -notcontains "skills/$skill/agents/openai.yaml") { throw "Missing Zhiying candidate: $skill" }
  }
  foreach ($file in @('docs/ZHIYING.md','scripts/connect-zhiying-local.mjs','scripts/install-seedance-skills.mjs','scripts/seedance-skill.mjs','scripts/seedance-codex-skills.mjs','dist/zhiying/models.js','dist/zhiying/client.js','dist/zhiying/media.js','dist/zhiying/credentials.js')) {
    if ($pack.files.path -notcontains $file) { throw "Missing Zhiying package resource: $file" }
  }
  foreach ($reference in @('character-board.md','scene-board.md','prop-board.md','first-frame.md','shared-visual-policy.md','handoff-contract.md')) {
    if ($pack.files.path -notcontains "skills/metasocli-reference-images/references/$reference") { throw "Missing image Skill template/contract: $reference" }
  }
  foreach ($reference in @('visual-style.md','character-board.md','scene-board.md','prop-board.md')) {
    if ($pack.files.path -notcontains "skills/metasoclitk/references/$reference") { throw "Missing metasoclitk template: $reference" }
  }
  if ($pack.files.path -notcontains 'docs/METASOCLITK_DEPLOYMENT.md') { throw 'Missing metasoclitk deployment instructions' }
  if ($pack.files.path -notcontains 'skills/metasocli-reference-images/scripts/validate_handoff.py') { throw 'Missing image Skill handoff validator' }
  foreach ($file in @('docs/CONTEXT_IR_WORKFLOW.md','dist/jobs/context-ir.js','dist/contracts/context-ir.js','dist/images/run.js','dist/images/client.js','docs/IMAGE_API_USAGE.md','scripts/connect-image-local.mjs','dist/jobs/video-retry.js','dist/contracts/video-retry.js','docs/VIDEO_UNKNOWN_RETRY.md')) {
    if ($pack.files.path -notcontains $file) { throw "Missing independent IR package resource: $file" }
  }
  $sentinels = @('story2libtv.cmd','node_modules/story-to-libtv/package.json','.codex/config.toml','.story2libtv-runtime/owner.json')
  foreach ($skill in @('story-to-libtv','video-prompt-to-libtv','seedance-segment-prompt-engine','story-reference-image-builder')) { $sentinels += ".codex/skills/$skill/SKILL.md" }
  $hashes = @{}
  foreach ($file in $sentinels) {
    $target = Join-Path $prefix $file
    New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
    if ($file -like '*package.json') { [IO.File]::WriteAllText($target,'{"name":"story-to-libtv","version":"0.2.22"}') }
    else { [IO.File]::WriteAllText($target,'old-install-sentinel') }
    $hashes[$target] = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
  }
  Invoke-Npm @('install','--global','--prefix',$prefix,'--offline','--ignore-scripts','--cache',$cache,$tarball)
  & $nodePath (Join-Path $prefix 'node_modules/metasocli/dist/cli/main.js') --version
  if ($LASTEXITCODE -ne 0) { throw 'Installed CLI did not start' }
  $installedHelp = & $nodePath (Join-Path $prefix 'node_modules/metasocli/dist/cli/main.js') --help
  if ($LASTEXITCODE -ne 0 -or ($installedHelp -join "`n") -notmatch 'batch retry' -or ($installedHelp -join "`n") -notmatch 'accept-unknown-result') { throw 'Installed CLI lacks the formal video retry entry' }
  if (-not (Test-Path -LiteralPath (Join-Path $prefix 'metasocli.cmd'))) { throw 'New command shim was not installed' }
  Invoke-Npm @('install','--global','--prefix',$prefix,'--offline','--ignore-scripts','--cache',$cache,$tarball)
  Invoke-Npm @('uninstall','--global','--prefix',$prefix,'--offline','--ignore-scripts','--cache',$cache,'metasocli')
  if (Test-Path -LiteralPath (Join-Path $prefix 'metasocli.cmd')) { throw 'New command shim remains after uninstall' }
  foreach ($target in $hashes.Keys) { if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $hashes[$target]) { throw 'An old installation sentinel changed' } }
  Write-Output 'PASS 18 Skill packages, offline install/reinstall/uninstall, 8 old installation sentinels unchanged.'
  if ($testExit -ne 0) { throw 'Offline package tests failed' }
  if ($TestFiles.Count) { Write-Output 'PASS targeted package retest.' }
  else { Write-Output 'PASS independent offline npm ci/build/tests.' }
} finally {
  Set-Location -LiteralPath $originalLocation
  foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name,$savedEnvironment[$name],'Process') }
  if (Test-Path -LiteralPath $testRoot) {
    $actual = (Resolve-Path -LiteralPath $testRoot).Path
    $tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if (-not $actual.StartsWith($tempBase,[StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $actual) -notlike 'metasocli-package-*') { throw 'Unsafe cleanup target' }
    Remove-Item -LiteralPath $actual -Recurse -Force
  }
}
