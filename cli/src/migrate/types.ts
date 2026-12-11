export type PackageDependencySection = 'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies'

export interface AppflowPackageMatch {
  name: string
  version: string
  section: PackageDependencySection
  replaceable: boolean
}

export type CapacitorConfigKind = 'json' | 'ts' | 'js'

export interface DetectedAppflowProject {
  projectDir: string
  packageJsonPath?: string
  capacitorVersion?: string
  capacitorMajor?: number
  appId?: string
  appName?: string
  webDir?: string
  appflowAppId?: string
  channel?: string
  updateMethod?: string
  maxVersions?: number
  minBackgroundDuration?: number
  strategy?: string
  signingKeyPath?: string
  configFilePath?: string
  configFileKind?: CapacitorConfigKind
  /** Raw snapshot captured during detection; stripped from sanitized reports before output. */
  configFileContent?: string
  configParseMode?: 'runtime' | 'static'
  ionicConfigPath?: string
  configXmlPath?: string
  hasCapgoUpdaterPackage: boolean
  hasExistingCapgoUpdaterConfig: boolean
  existingCapgoUpdaterConfig?: Record<string, unknown>
  hasUnresolvedApiHost: boolean
  unresolvedApiHostReason?: string
  hasUnresolvedUpdaterAppId: boolean
  unresolvedUpdaterAppIdReason?: string
  detectedPackages: AppflowPackageMatch[]
  cordovaPluginVariables: Record<string, string>
  warnings: string[]
}

export interface AppflowExportChannel {
  name: string
  appId?: string
  platform?: string
  public?: boolean
  automation?: string
}

export interface AppflowExportEnvironment {
  name: string
  appId?: string
  variableKeys: string[]
  secretKeys: string[]
}

export interface AppflowExportNativeConfig {
  name: string
  appId?: string
  bundleId?: string
  platform?: string
}

export interface AppflowExportDestination {
  name: string
  appId?: string
  platform?: string
  type?: string
}

export interface AppflowExportApp {
  id: string
  name?: string
  bundleId?: string
  orgId?: string
  channels: string[]
}

export interface ParsedAppflowExport {
  sourcePath: string
  sourceType: 'json' | 'zip'
  orgName?: string
  apps: AppflowExportApp[]
  channels: AppflowExportChannel[]
  environments: AppflowExportEnvironment[]
  nativeConfigs: AppflowExportNativeConfig[]
  destinations: AppflowExportDestination[]
  warnings: string[]
}

export interface CapgoUpdaterSuggestedConfig {
  appId?: string
  autoUpdate: boolean | 'off' | 'atBackground' | 'atInstall' | 'onLaunch' | 'always' | 'onlyDownload'
  defaultChannel?: string
  directUpdate?: 'atInstall' | 'always' | 'onLaunch' | boolean
  autoDeleteFailed?: boolean
  autoDeletePrevious?: boolean
}

export interface ConfigPatchPlan {
  targetPath?: string
  kind?: CapacitorConfigKind
  canAutoApply: boolean
  reason?: string
  originalContent?: string
  updatedContent?: string
  diff: string
}

export interface MigrationChecklistStep {
  id: string
  title: string
  details: string
  command?: string
}

export interface AppflowMigrationCiCommands {
  installUpdater?: string
  uninstallAppflow?: string
  bundleUpload?: string
  buildIos: string
  buildAndroid: string
  importCredentials: string
  createChannels: string[]
}

export interface AppflowMigrationPlan {
  detected: DetectedAppflowProject
  exportData?: ParsedAppflowExport
  matchedExportAppId?: string
  hasAppflowSignals: boolean
  capgoAppId?: string
  appflowAppIds: string[]
  defaultChannel?: string
  channels: string[]
  suggestedUpdaterConfig: CapgoUpdaterSuggestedConfig
  mappingNotes: string[]
  configPatch: ConfigPatchPlan
  ciCommands: AppflowMigrationCiCommands
  checklist: MigrationChecklistStep[]
  warnings: string[]
}

export interface ChannelCreationOutcome {
  channel: string
  status: 'created' | 'exists' | 'skipped' | 'failed'
  reason?: string
}

export interface MigrateAppflowResult {
  mode: 'dry-run' | 'apply'
  plan: AppflowMigrationPlan
  configWritten: boolean
  configWrittenPath?: string
  channelResults: ChannelCreationOutcome[]
  applyError?: string
}
