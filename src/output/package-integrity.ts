import fs from 'node:fs/promises';
import path from 'node:path';
import { operationId } from '../evidence/identity.js';
import {
  fileStatus,
  fileStatusMessage,
  type FileStatus,
} from '../file-status.js';

export interface PackageReferenceIssue {
  artifact: string;
  reference: string;
  message: string;
}

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value))
    return value.filter((item): item is string => typeof item === 'string');
  return [];
}

async function readJson(
  file: string,
  artifact: string,
  issues: PackageReferenceIssue[],
): Promise<JsonRecord | undefined> {
  try {
    return record(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch (error) {
    issues.push({
      artifact,
      reference: artifact,
      message: `Referenced JSON artifact could not be read: ${error instanceof Error ? error.message : String(error)}`,
    });
    return undefined;
  }
}

export async function validateOutputPackageReferences(
  outputDir: string,
): Promise<PackageReferenceIssue[]> {
  const root = path.resolve(outputDir);
  const issues: PackageReferenceIssue[] = [];
  const checked = new Map<string, FileStatus>();

  const check = async (
    owner: string,
    reference: string,
    base = root,
  ): Promise<string | undefined> => {
    const target = path.resolve(base, ...reference.split('/'));
    const relative = path.relative(root, target);
    if (
      path.isAbsolute(reference) ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`)
    ) {
      issues.push({
        artifact: owner,
        reference,
        message: 'Artifact reference escapes the output directory',
      });
      return undefined;
    }
    let status = checked.get(target);
    if (!status) {
      status = await fileStatus(target);
      checked.set(target, status);
    }
    if (status.kind !== 'file') {
      issues.push({
        artifact: owner,
        reference,
        message: `Referenced artifact ${fileStatusMessage(status)}`,
      });
      return undefined;
    }
    return target;
  };

  const sourcesPath = await check('package', 'sources.json');
  if (sourcesPath) {
    const registry = await readJson(sourcesPath, 'sources.json', issues);
    const sources = Array.isArray(registry?.sources)
      ? registry.sources.map(record)
      : [];
    const ids = new Set(sources.map((source) => source.id));
    for (const source of sources) {
      for (const lineage of Array.isArray(source.lineage)
        ? source.lineage.map(record)
        : []) {
        if (!ids.has(lineage.sourceId))
          issues.push({
            artifact: 'sources.json',
            reference: String(lineage.sourceId),
            message: `Source ${String(source.id)} has dangling ${String(lineage.relation)} lineage`,
          });
      }
    }
  }
  const manifestPath = await check('package', 'manifest.json');
  const inventoryPath = await check('package', 'inventory.json');
  const readinessPath = await check('package', 'release-readiness.json');
  const findingsPath = await check('package', 'findings.json');
  const decisionsPath = await check('package', 'decisions.json');
  if (!manifestPath || !inventoryPath || !readinessPath) return issues;

  const manifest = await readJson(manifestPath, 'manifest.json', issues);
  const inventory = await readJson(inventoryPath, 'inventory.json', issues);
  const readiness = await readJson(
    readinessPath,
    'release-readiness.json',
    issues,
  );
  const findings = findingsPath
    ? await readJson(findingsPath, 'findings.json', issues)
    : undefined;
  const decisions = decisionsPath
    ? await readJson(decisionsPath, 'decisions.json', issues)
    : undefined;

  const inventoryOperations = Array.isArray(inventory?.operations)
    ? inventory.operations.map(record)
    : [];
  const inventoryByOperation = new Map<string, JsonRecord>();
  const inventoryBySlug = new Map<string, JsonRecord>();
  for (const operation of inventoryOperations) {
    const id =
      typeof operation.operationId === 'string' ? operation.operationId : '';
    const slug = typeof operation.slug === 'string' ? operation.slug : '';
    if (id && inventoryByOperation.has(id))
      issues.push({
        artifact: 'inventory.json',
        reference: id,
        message: 'Duplicate operation ID',
      });
    if (slug && inventoryBySlug.has(slug))
      issues.push({
        artifact: 'inventory.json',
        reference: slug,
        message: 'Duplicate endpoint slug',
      });
    if (id) inventoryByOperation.set(id, operation);
    if (slug) inventoryBySlug.set(slug, operation);
  }

  const manifestArtifacts = record(manifest?.artifacts);
  for (const [key, value] of Object.entries(manifestArtifacts)) {
    if (typeof value === 'string') await check('manifest.json', value);
    else if (key === 'schemas') {
      const referenced = Object.values(record(value)).flatMap(strings);
      for (const reference of referenced)
        await check('manifest.json', reference);
      // The manifest is the entry point for schema discovery, so every published schema is listed.
      const published = await fs
        .readdir(path.join(root, 'schemas'))
        .catch(() => [] as string[]);
      for (const file of published
        .filter((name) => name.endsWith('.json'))
        .sort()) {
        if (!referenced.includes(`schemas/${file}`))
          issues.push({
            artifact: 'manifest.json',
            reference: `schemas/${file}`,
            message:
              'Published schema is not referenced from manifest.artifacts.schemas',
          });
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        const descriptor = record(item);
        for (const reference of strings(descriptor.artifact)) {
          const target = await check('manifest.json', reference);
          if (
            !target ||
            !['planningContracts', 'resolvedContracts'].includes(key)
          )
            continue;
          const projection = await readJson(target, reference, issues);
          if (descriptor.operationId !== projection?.operationId) {
            issues.push({
              artifact: 'manifest.json',
              reference,
              message: `Manifest operation ID ${String(descriptor.operationId)} does not match referenced contract ${String(projection?.operationId)}`,
            });
          }
        }
      }
    }
  }

  for (const catalog of [findings, decisions]) {
    const seen = new Set<string>();
    for (const item of [
      ...(Array.isArray(catalog?.findings) ? catalog.findings : []),
      ...(Array.isArray(catalog?.decisions) ? catalog.decisions : []),
    ]) {
      const id = record(item).id;
      if (typeof id !== 'string') continue;
      if (seen.has(id))
        issues.push({
          artifact: catalog === findings ? 'findings.json' : 'decisions.json',
          reference: id,
          message: 'Catalog item ID is not unique',
        });
      seen.add(id);
    }
    for (const item of [
      ...(Array.isArray(catalog?.findings) ? catalog.findings : []),
      ...(Array.isArray(catalog?.decisions) ? catalog.decisions : []),
    ]) {
      for (const reference of strings(record(item).endpointReport))
        await check(
          catalog === findings ? 'findings.json' : 'decisions.json',
          reference,
        );
      const context = record(item);
      const inventoryOperation =
        typeof context.operationId === 'string'
          ? inventoryByOperation.get(context.operationId)
          : undefined;
      if (!inventoryOperation)
        issues.push({
          artifact: catalog === findings ? 'findings.json' : 'decisions.json',
          reference: String(context.operationId),
          message: 'Catalog item references an unknown operation',
        });
      else {
        if (context.endpointSlug !== inventoryOperation.slug)
          issues.push({
            artifact: catalog === findings ? 'findings.json' : 'decisions.json',
            reference: String(context.endpointSlug),
            message: 'Catalog endpoint slug does not match inventory',
          });
        if (
          context.endpointReport !== record(inventoryOperation.artifacts).report
        )
          issues.push({
            artifact: catalog === findings ? 'findings.json' : 'decisions.json',
            reference: String(context.endpointReport),
            message: 'Catalog endpoint report does not match inventory',
          });
      }
    }
  }

  for (const operation of inventoryOperations) {
    const artifacts = record(operation.artifacts);
    for (const value of Object.values(artifacts)) {
      if (typeof value === 'string') await check('inventory.json', value);
      else
        for (const reference of strings(value))
          await check('inventory.json', reference);
    }

    const reportReference = strings(artifacts.report)[0];
    const reportPath = reportReference
      ? await check('inventory.json', reportReference)
      : undefined;
    if (reportPath) {
      const report = await readJson(reportPath, reportReference, issues);
      const endpointDir = path.dirname(reportPath);
      const reportOperation = record(report?.operation);
      if (
        typeof reportOperation.method === 'string' &&
        typeof reportOperation.path === 'string'
      ) {
        const reportOperationId = operationId(
          reportOperation.method,
          reportOperation.path,
        );
        if (reportOperationId !== operation.operationId)
          issues.push({
            artifact: reportReference,
            reference: reportOperationId,
            message: 'Report operation identity does not match inventory',
          });
      }
      for (const reference of strings(report?.openapiInputRef))
        await check(reportReference, reference, endpointDir);
      for (const reference of Object.values(
        record(report?.evidenceIndex),
      ).flatMap(strings))
        await check(reportReference, reference, endpointDir);
      for (const execution of Array.isArray(report?.executions)
        ? report.executions
        : []) {
        for (const reference of strings(record(execution).evidenceRef))
          await check(reportReference, reference, endpointDir);
      }
    }

    const evidenceIndexReference = strings(artifacts.evidenceIndex)[0];
    const evidenceIndexPath = evidenceIndexReference
      ? await check('inventory.json', evidenceIndexReference)
      : undefined;
    if (evidenceIndexPath) {
      const evidenceIndex = await readJson(
        evidenceIndexPath,
        evidenceIndexReference,
        issues,
      );
      const endpointDir = path.dirname(path.dirname(evidenceIndexPath));
      const executionIds = new Set<string>();
      for (const execution of Array.isArray(evidenceIndex?.executions)
        ? evidenceIndex.executions
        : []) {
        const entry = record(execution);
        const executionId =
          typeof entry.executionId === 'string' ? entry.executionId : '';
        if (executionId && executionIds.has(executionId))
          issues.push({
            artifact: evidenceIndexReference,
            reference: executionId,
            message: 'Duplicate execution ID',
          });
        if (executionId) executionIds.add(executionId);
        for (const reference of strings(entry.artifact)) {
          const target = await check(
            evidenceIndexReference,
            reference,
            endpointDir,
          );
          if (!target) continue;
          const evidence = await readJson(
            target,
            `${path.dirname(evidenceIndexReference)}/${reference}`,
            issues,
          );
          if (evidence?.id !== undefined && evidence.id !== executionId)
            issues.push({
              artifact: evidenceIndexReference,
              reference,
              message: `Execution ID ${executionId} does not match evidence artifact ${String(evidence.id)}`,
            });
        }
      }
    }

    const catalogReference = strings(artifacts.responseCatalog)[0];
    const catalogPath = catalogReference
      ? await check('inventory.json', catalogReference)
      : undefined;
    if (catalogPath) {
      const catalog = await readJson(catalogPath, catalogReference, issues);
      if (catalog?.operationId !== operation.operationId)
        issues.push({
          artifact: catalogReference,
          reference: String(catalog?.operationId),
          message:
            'Response catalog operation identity does not match inventory',
        });
      for (const variant of Array.isArray(catalog?.observed)
        ? catalog.observed
        : []) {
        for (const execution of Array.isArray(record(variant).executions)
          ? (record(variant).executions as unknown[])
          : []) {
          for (const reference of strings(record(execution).artifact))
            await check(catalogReference, reference, path.dirname(catalogPath));
        }
      }
    }

    const openapiReference = strings(artifacts.openapiInput)[0];
    const openapiPath = openapiReference
      ? await check('inventory.json', openapiReference)
      : undefined;
    if (openapiPath) {
      const openapi = await readJson(openapiPath, openapiReference, issues);
      const endpointDir = path.dirname(openapiPath);
      for (const reference of Object.values(
        record(openapi?.evidenceIndex),
      ).flatMap(strings))
        await check(openapiReference, reference, endpointDir);
    }
  }

  // Plugin identity must resolve: every plugin-attributed source names a loaded plugin, and every
  // plugin diagnostic names a loaded plugin and, when operation-scoped, a known operation.
  const pluginsReference =
    typeof manifestArtifacts.plugins === 'string'
      ? manifestArtifacts.plugins
      : undefined;
  const pluginsPath = pluginsReference
    ? path.resolve(root, pluginsReference)
    : undefined;
  const pluginRegistry =
    pluginsPath && checked.get(pluginsPath)
      ? await readJson(pluginsPath, 'plugins.json', issues)
      : undefined;
  const loadedPlugins = new Map(
    (Array.isArray(pluginRegistry?.plugins)
      ? pluginRegistry.plugins.map(record)
      : []
    ).map((plugin) => [String(plugin.name), plugin]),
  );
  for (const plugin of Array.isArray(manifest?.plugins)
    ? manifest.plugins.map(record)
    : []) {
    const loaded = loadedPlugins.get(String(plugin.name));
    if (!loaded || loaded.version !== plugin.version)
      issues.push({
        artifact: 'manifest.json',
        reference: String(plugin.name),
        message: 'Manifest plugin is not described by plugins.json',
      });
  }
  for (const diagnostic of Array.isArray(pluginRegistry?.diagnostics)
    ? pluginRegistry.diagnostics.map(record)
    : []) {
    const name = String(record(diagnostic.plugin).name);
    if (!loadedPlugins.has(name))
      issues.push({
        artifact: 'plugins.json',
        reference: name,
        message: 'Plugin diagnostic names a plugin that was not loaded',
      });
    if (
      typeof diagnostic.operationId === 'string' &&
      !inventoryByOperation.has(diagnostic.operationId)
    )
      issues.push({
        artifact: 'plugins.json',
        reference: diagnostic.operationId,
        message: 'Plugin diagnostic references an unknown operation',
      });
    for (const reference of strings(diagnostic.endpointReport))
      await check('plugins.json', reference);
  }
  if (sourcesPath) {
    const registry = await readJson(sourcesPath, 'sources.json', issues);
    for (const source of Array.isArray(registry?.sources)
      ? registry.sources.map(record)
      : []) {
      const plugin = record(source.plugin);
      if (source.plugin === undefined) continue;
      const loaded = loadedPlugins.get(String(plugin.name));
      if (!loaded || loaded.version !== plugin.version)
        issues.push({
          artifact: 'sources.json',
          reference: String(source.id),
          message: `Source is attributed to plugin ${String(plugin.name)}, which plugins.json does not describe`,
        });
    }
  }

  const readinessIds = new Set<string>();
  for (const operationValue of Array.isArray(readiness?.operations)
    ? readiness.operations
    : []) {
    const operation = record(operationValue);
    const id =
      typeof operation.operationId === 'string' ? operation.operationId : '';
    if (id && readinessIds.has(id))
      issues.push({
        artifact: 'release-readiness.json',
        reference: id,
        message: 'Duplicate readiness operation',
      });
    if (id) readinessIds.add(id);
    const inventoryOperation = id ? inventoryByOperation.get(id) : undefined;
    if (!inventoryOperation)
      issues.push({
        artifact: 'release-readiness.json',
        reference: id,
        message: 'Readiness entry references an unknown operation',
      });
    else if (operation.slug !== inventoryOperation.slug)
      issues.push({
        artifact: 'release-readiness.json',
        reference: String(operation.slug),
        message: 'Readiness slug does not match inventory',
      });
    for (const gate of Array.isArray(operation.gates)
      ? (operation.gates as unknown[])
      : []) {
      for (const reference of strings(record(gate).references))
        await check('release-readiness.json', reference);
    }
  }
  for (const id of inventoryByOperation.keys()) {
    if (!readinessIds.has(id))
      issues.push({
        artifact: 'release-readiness.json',
        reference: id,
        message: 'Inventory operation has no readiness entry',
      });
  }

  return issues;
}

export async function assertOutputPackageIntegrity(
  outputDir: string,
): Promise<void> {
  const issues = await validateOutputPackageReferences(outputDir);
  if (issues.length)
    throw new Error(
      `Output package reference integrity failed:\n${issues.map((issue) => `- ${issue.artifact}: ${issue.message} (${issue.reference})`).join('\n')}`,
    );
}
