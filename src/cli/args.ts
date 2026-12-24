export interface CliArgs {
  configPath?: string;
  docsRoot?: string;
  apiBaseUrl?: string;
  outputDir?: string;
  postmanCollection?: string;
  envFile?: string;
  maxPages?: number;
  pages?: string[];
  allSite?: boolean;
  dryRun?: boolean;
  help?: boolean;
  version?: boolean;
  sourceIds?: string[];
  command?: 'validate' | 'inspect';
  reportPath?: string;
  fixturesDir?: string;
  openapiOutput?: boolean;
}
