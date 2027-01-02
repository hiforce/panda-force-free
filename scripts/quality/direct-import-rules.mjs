/**
 * @typedef {string | RegExp | ((path: string) => boolean)} PathMatcher
 * @typedef {PathMatcher | readonly PathMatcher[]} PathSelector
 * @typedef {{
 *   from: string;
 *   to: string;
 *   kind: string;
 *   features: ReadonlySet<string>;
 * }} ImportRuleMatchContext
 * @typedef {{
 *   from?: PathSelector;
 *   to?: PathSelector;
 *   pathTo?: PathSelector;
 *   kinds?: readonly string[];
 *   when?: (context: ImportRuleMatchContext) => boolean;
 *   exemptions?: readonly ArchitectureRule[];
 *   stop?: boolean;
 *   effect?: "allow";
 *   baselineFamily?: string;
 *   pathGroup?: string;
 *   reportDirect?: boolean;
 * }} ArchitectureRuleScope
 * @typedef {ArchitectureRuleScope & { id: string; reason: string }} ArchitectureRule
 */

const clientCompositionEntry = "client/composition/application.ts";
const clientAppEntry = "client/composition/app.js";
const clientAuthEntry = "client/auth/auth-bootstrap.ts";
const featuresWithInjectedPersistence = [
  /^server\/builds\/integration\/(?:feature|sample-routes)\.ts$/,
  /^server\/connections\/(?:integration\/(?:feature|mysql-feature|runtime|consent-page)|persistence|record-port|(?:mysql-)?(?:secret-)?service)\.ts$/,
  /^server\/connections\/(?:accounts\/(?:ports|token-port|(?:mysql-)?service)|oauth\/(?:ports|owner-port|(?:mysql-)?service)|adapters\/(?:mysql-)?sftp-trust)\.ts$/,
  /^server\/content-access\/(?:integration\/feature|storage\/ports)\.ts$/,
  /^server\/delivery\/(?:integration\/(?:mysql-)?(?:social-)?feature|site-storage-port|workflow-storage-port|service|worker(?:-loop)?|workflows\/runner)\.ts$/,
  /^server\/delivery\/(?:social\/(?:continuation|recovery|workflows|(?:mysql-)?service)|workflows\/(?:mysql-)?(?:worker|effects))\.ts$/,
  /^server\/editorial\/integration\/(?:feature|mysql-feature|feature-runtime)\.ts$/,
  /^server\/editorial\/(?:(?:async-)?ports|(?:mysql-)?(?:applications|service))\.ts$/,
  /^server\/editorial\/jobs\/(?:contracts|worker-runtime|(?:mysql-)?(?:service|worker))\.ts$/,
  /^server\/plugins\/integration\/(?:feature|site-sample-feature|site-fixture-preview|site-sample-routes)\.ts$/,
  /^server\/publishing\/(?:integration\/feature|ports|variant-service)\.ts$/,
  /^server\/harness\/feature\.ts$/,
];
const featureStorageAdapters = [
  /^server\/builds\/(?:repository|mysql|artifacts|resource-inputs|(?:mysql-)?project-resource-repository|adapters\/http-executor)\.ts$/,
  /^server\/connections\/(?:(?:accounts|credentials)\/(?:mysql-)?repository|oauth\/(?:mysql-)?attempts|repository|storage\/mysql-connections)\.ts$/,
  /^server\/connections\/(?:integration\/(?:config|(?:mysql-)?key-provider)|adapters\/local-targets)\.ts$/,
  /^server\/remote-files\/(?:sftp|site)\.ts$/,
  /^server\/content-access\/storage\/(?!ports\.ts$)/,
  /^server\/delivery\/(?:mysql-)?repository\.ts$/,
  /^server\/delivery\/(?:integration\/mysql-persistence|storage\/(?:mysql-)?(?:workflows|workflow-[a-z-]+|leases))\.ts$/,
  /^server\/editorial\/(?:(?:jobs|history)\/)?(?:(?:mysql-)?repository|mysql-session)\.ts$/,
  /^server\/publishing\/(?:mysql-)?(?:file-)?variant-repository\.ts$/,
  /^server\/plugins\/storage\//,
  /^server\/packages\/mysql-ledger\.ts$/,
  /^server\/harness\/(?:history-lookup-command|workspaces|profiles|storage\/[^/]+)\.ts$/,
  /^server\/workspace\/attachment-workspace\.ts$/,
];
const browserInterfaceDependencies = {
  "conversation-renderers": ["conversation-presentation", "conversation-interactions"],
  "conversation-presentation": [],
  "conversation-interactions": ["ui"],
  "source-import": [],
  "storage-connections": [],
  "template-previews": [],
  sidebar: ["ui"],
};
/** @param {string} from */
const nativePersistence = (from) =>
  from.startsWith("server/") && (from.includes("/storage/") || /\/(?:mysql(?:[-./])|migrate\.ts$)/.test(from));
/**
 * @param {string} id
 * @param {string} reason
 * @param {ArchitectureRuleScope} scope
 * @returns {ArchitectureRule}
 */
function edgeRule(id, reason, scope) {
  return { id, reason, ...scope };
}
/**
 * @param {string} id
 * @param {string} reason
 * @param {ArchitectureRuleScope} scope
 * @returns {ArchitectureRule}
 */
function allowRule(id, reason, scope) {
  return { id, reason, ...scope, effect: "allow" };
}

/** @param {string} owner */
function browserDirectory(owner) {
  const literal = owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("^client/" + literal + "/");
}

const browserInterfaceRules = Object.entries(browserInterfaceDependencies).map(([owner, ports]) => {
  return edgeRule(
    "browser-interface." + owner,
    "Browser presentation and source intake depend on neutral contracts and browser infrastructure",
    {
      from: browserDirectory(owner),
      exemptions: [
        edgeRule(
          "own-and-neutral-ports",
          "Presentation interfaces use their own code and neutral browser infrastructure",
          {
            to: [browserDirectory(owner), /^client\/(?:core|i18n)\//, /^shared\//],
          },
        ),
        ...ports.map((port) =>
          edgeRule("interface-port." + port, "This browser interface consumes the declared " + port + " port", {
            to: browserDirectory(port),
          }),
        ),
        edgeRule("contract-types", "Presentation interfaces consume neutral application declarations as types", {
          to: /^client\/contracts\//,
          kinds: ["type"],
        }),
      ],
    },
  );
});

/**
 * Internal rules are ordered. A terminal allowance preserves the established precedence of trusted adapters.
 * @param {readonly ArchitectureRule[]} sharedRules
 * @returns {ArchitectureRule[]}
 */
export function localImportRules(sharedRules) {
  return [
    ...browserInterfaceRules,
    edgeRule(
      "composition.injected-persistence",
      "Feature composition receives persistence without selecting storage adapters",
      {
        from: featuresWithInjectedPersistence,
        to: featureStorageAdapters,
      },
    ),
    edgeRule(
      "database.sqlite-read-capability",
      "Native SQLite read capabilities belong to publication storage and offline content migration",
      {
        to: "server/database/read-queries.ts",
        exemptions: [
          edgeRule(
            "publication-and-offline-migration",
            "Publication storage and the offline document importer own SQLite reads",
            { from: /^(?:server\/project-content\/migration|server\/delivery\/storage)\//, stop: true },
          ),
          edgeRule("migration-context-type", "The offline history context references the read capability as a type", {
            from: "server/content-migration/history/context.ts",
            kinds: ["type"],
            stop: true,
          }),
        ],
      },
    ),
    edgeRule("filesystem.durability", "Filesystem durability cannot import application modules or contracts", {
      from: "server/fs/durability.ts",
    }),
    allowRule("ALLOW.package-ownership-async", "Package ownership uses the neutral async metadata adapter", {
      from: /^server\/packages\/ownership\//,
      to: "shared/async-value.ts",
    }),
    allowRule("ALLOW.version-lease-ledger", "The MySQL version adapter shares the package lease ledger", {
      from: "server/packages/versions/mysql.ts",
      to: "server/packages/mysql-ledger.ts",
    }),
    ...sharedRules,
    edgeRule("stored-records.neutral", "Stored records cannot depend on application or conversation behavior", {
      from: /^server\/storage-records\//,
      to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/storage-records/"),
    }),
    edgeRule("conversation-history.records", "Shared conversation contracts consume neutral record interfaces", {
      from: /^server\/conversation-history\//,
      to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/conversation-history/"),
      exemptions: [
        edgeRule("record-port-types", "Conversation history may use neutral record interfaces as types", {
          to: /^server\/storage-records\//,
          kinds: ["type"],
        }),
      ],
    }),
    edgeRule(
      "text-index.neutral",
      "Text index contracts and analyzer recipes are independent of application features",
      {
        from: /^server\/text-index\//,
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/text-index/"),
      },
    ),
    allowRule(
      "ALLOW.template-native-ownership-type",
      "Native template workflows consume the ownership port as a type",
      { from: "server/templates/native/service.ts", to: "server/packages/ownership/ports.ts", kinds: ["type"] },
    ),
    allowRule(
      "ALLOW.template-version-contract-type",
      "Template version policy consumes the immutable version contract as a type",
      {
        from: "server/templates/native/version-policy.ts",
        to: "server/packages/versions/contracts.ts",
        kinds: ["type"],
      },
    ),
    allowRule(
      "ALLOW.template-native-registry-policy",
      "Native registry adapters inject the shared template version policy",
      {
        from: (from) =>
          ["server/templates/storage/native-registry.ts", "server/templates/storage/mysql-native-registry.ts"].includes(
            from,
          ),
        to: "server/templates/native/version-policy.ts",
      },
    ),
    allowRule(
      "ALLOW.native-database-primitives",
      "Native storage and offline migration adapters consume neutral database primitives",
      {
        from: nativePersistence,
        to: /^server\/database\/(?:mysql-model\.ts|mysql-session\.ts|consistent-read\.ts|data-migration\.ts|modules\/[a-z0-9-]+\.(?:ts|json))$/,
      },
    ),
    edgeRule(
      "search.resource-storage",
      "Resource ownership and cleanup consume physical storage and registry ports without selecting adapters",
      { from: /^server\/search\/resources\//, to: /^server\/search\/(?:storage|providers|integration)\// },
    ),
    edgeRule("shared.portable", "Shared modules cannot depend on a runtime application", {
      when: ({ from, to }) =>
        !(
          to === "ai-core/browser.ts" &&
          /^shared\/harness\/(?:attachments|capabilities|context-budget|contracts|presentation)\.ts$/.test(from)
        ),
      from: /^shared(?:\/|$)/,
      to: (to) => to.split("/")[0] !== "shared",
    }),
    edgeRule(
      "cli.portable",
      "Standalone CLI and MCP clients depend only on versioned shared contracts, not server or Web runtimes",
      { from: /^cli(?:\/|$)/, to: (to) => !["cli", "shared"].includes(to.split("/")[0]) },
    ),
    edgeRule(
      "content-access.ports",
      "Content authorization consumes membership ports; only integration selects configuration, project files or grant storage",
      {
        from: (from) =>
          from.startsWith("server/content-access/") && !/^server\/content-access\/(?:integration|storage)\//.test(from),
        to: (to) =>
          to.split("/")[0] === "server" &&
          (!to.startsWith("server/content-access/") || /^server\/content-access\/(?:integration|storage)\//.test(to)),
      },
    ),
    edgeRule(
      "content-access.storage",
      "Content grant persistence cannot acquire HTTP handlers, content writers or task workflows",
      {
        from: /^server\/content-access\/storage\//,
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/content-access/storage/"),
        exemptions: [
          edgeRule("grant-contract", "Grant storage implements the domain contract", {
            to: "server/content-access/contracts.ts",
          }),
        ],
      },
    ),
    edgeRule(
      "cli-auth.ports",
      "CLI authentication consumes a credential port; only the composition root selects persistence",
      {
        from: /^server\/cli\/auth\//,
        to: (to) => to.split("/")[0] === "server" && (!to.startsWith("server/cli/auth/") || to.endsWith("/sqlite.ts")),
        exemptions: [
          edgeRule("sqlite-adapter", "The SQLite credential adapter implements the native store", {
            from: /\/sqlite\.ts$/,
          }),
        ],
      },
    ),
    edgeRule(
      "skills.shared-contracts",
      "Skill contracts and composition depend only on their domain and neutral package primitives",
      { from: /^shared\/skills\//, to: (to) => !/^shared\/(?:skills|packages)\//.test(to) },
    ),
    edgeRule(
      "packages.shared-primitives",
      "Neutral package primitives cannot depend on a feature manifest, installer or execution protocol",
      { from: /^shared\/packages\//, to: (to) => !to.startsWith("shared/packages/") },
    ),
    edgeRule(
      "creation.application-ports",
      "Creation workflows consume neutral ports; only integration selects document, skill, HTTP or engine adapters",
      {
        from: (from) => from.startsWith("server/creation/") && !from.startsWith("server/creation/integration/"),
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/creation/"),
      },
    ),
    edgeRule("creation.guidance-port", "Only creation integration may select the skill guidance adapter", {
      from: (from) => from.startsWith("server/creation/") && !from.startsWith("server/creation/integration/"),
      to: "server/creation/integration/skill-guidance.ts",
    }),
    edgeRule("creation.storage-adapters", "Creation workflows cannot select concrete task databases or output files", {
      from: (from) => from.startsWith("server/creation/") && !/^server\/creation\/(?:storage|integration)\//.test(from),
      to: /^server\/creation\/storage\//,
    }),
    edgeRule(
      "creation.storage-contracts",
      "Creation persistence cannot depend on application tool dispatch or output orchestration",
      {
        from: /^server\/creation\/storage\//,
        to: (to) => to.startsWith("server/creation/") && !to.startsWith("server/creation/storage/"),
        exemptions: [
          edgeRule("record-contracts", "Creation storage uses the contracts that define its persisted records", {
            to: (to) =>
              [
                "server/creation/contracts.ts",
                "server/creation/ports.ts",
                "server/creation/validation.ts",
                "server/creation/questions/contracts.ts",
                "server/creation/messages/contracts.ts",
                "server/creation/goals/contracts.ts",
                "server/creation/history/contracts.ts",
              ].includes(to),
          }),
        ],
      },
    ),
    edgeRule(
      "knowledge.application-ports",
      "Knowledge use cases receive neutral authority and persistence ports; only integration selects adapters",
      {
        from: (from) =>
          from.startsWith("server/knowledge/") && !/^server\/knowledge\/(?:integration|storage)\//.test(from),
        to: (to) =>
          to.split("/")[0] === "server" &&
          (!to.startsWith("server/knowledge/") || /^server\/knowledge\/(?:integration|storage)\//.test(to)),
      },
    ),
    edgeRule(
      "knowledge.storage-contracts",
      "Knowledge metadata persistence cannot acquire workflows, engines or file/Git application authority",
      {
        from: /^server\/knowledge\/storage\//,
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/knowledge/storage/"),
        exemptions: [
          edgeRule("record-contracts", "Knowledge storage uses bounded task, catalog and metadata contracts", {
            to: [
              "server/knowledge/tasks/contracts.ts",
              "server/knowledge/tasks/access.ts",
              "server/knowledge/review/contracts.ts",
              "server/knowledge/catalog/contracts.ts",
              "server/knowledge/generation/contracts.ts",
              "server/knowledge/metadata-ports.ts",
            ],
          }),
        ],
      },
    ),
    edgeRule(
      "engine-tools.task-authority",
      "Application tool engine adapters cannot acquire task authority or concrete artifact storage",
      {
        from: /^server\/engines\/application-tools\//,
        to: /^server\/(?:creation|knowledge|documents|skills|templates|publishing|delivery)\//,
      },
    ),
    edgeRule("sources.creation", "Sources, skills and templates do not depend on creation task workflows", {
      from: /^server\/(?:documents|skills|templates|project-content)\//,
      to: /^server\/creation\//,
    }),
    edgeRule(
      "office.package-primitives",
      "Office package primitives cannot depend on slide editing, template installation or application services",
      {
        from: /^server\/packages\/opc\//,
        to: (to) => !to.startsWith("server/packages/opc/") && !to.startsWith("shared/packages/"),
      },
    ),
    edgeRule(
      "packages.source-ownership",
      "Source ownership cannot depend on template types, native Office or application authority",
      {
        from: /^server\/packages\/ownership\//,
        to: (to) => !to.startsWith("server/packages/") && !to.startsWith("shared/packages/"),
      },
    ),
    edgeRule(
      "packages.version-policy",
      "Immutable version transactions depend on injected format policies, not concrete template features",
      {
        from: /^server\/packages\/versions\//,
        to: (to) => !to.startsWith("server/packages/versions/") && !to.startsWith("shared/packages/"),
      },
    ),
    edgeRule(
      "slides.native-commands",
      "Native presentation commands compose neutral source and version ports without application or site services",
      {
        from: /^server\/slides\/templates\//,
        to: (to) =>
          to.split("/")[0] === "server" && !to.startsWith("server/slides/") && !to.startsWith("server/packages/"),
      },
    ),
    edgeRule("slides.registry-port", "Native presentation commands receive their registry through a port", {
      from: /^server\/slides\/templates\//,
      to: /^server\/slides\/storage\//,
    }),
    edgeRule(
      "server.application-entry",
      "Only the server entry point and application composition may select concrete wiring",
      {
        from: (from) => !from.startsWith("server/application/"),
        to: /^server\/application\//,
        exemptions: [
          edgeRule("entrypoint", "The server entry point selects its own application composition", {
            from: "server/main.ts",
          }),
        ],
      },
    ),
    edgeRule(
      "creative.assets-queries",
      "Creative assets expose owned reads and writes without importing workflows or saved-source queries",
      { from: /^server\/creative\//, to: /^server\/(?:creation|content-sources)\// },
    ),
    edgeRule("runtime.client-server", "Client and server communicate through contracts, not source imports", {
      when: ({ from, to }) =>
        (from.split("/")[0] === "client" && to.split("/")[0] === "server") ||
        (from.split("/")[0] === "server" && to.split("/")[0] === "client"),
    }),
    edgeRule("browser.infrastructure", "Browser infrastructure cannot acquire shell or feature dependencies", {
      from: /^client\/core\//,
      to: (to) => !to.startsWith("client/core/") && !to.startsWith("shared/"),
    }),
    edgeRule("browser.shared-ui", "Shared browser UI primitives cannot select feature or shell implementations", {
      from: /^client\/ui\//,
      to: (to) => !["client/ui/", "client/core/", "client/i18n/", "shared/"].some((prefix) => to.startsWith(prefix)),
    }),
    edgeRule("browser.localization", "Browser localization cannot import UI, feature or application modules", {
      from: /^client\/i18n\//,
      to: (to) => !["client/i18n/", "client/core/", "shared/"].some((prefix) => to.startsWith(prefix)),
    }),
    edgeRule(
      "original-storage.workspace-tools",
      "Original storage reads the connection catalog without selecting a workspace tool",
      { from: /^client\/original-storage\//, to: /^client\/workspace-tools\// },
    ),
    edgeRule(
      "workspace-tools.storage-api",
      "Workspace tools can use the original storage transport without selecting settings views",
      {
        from: /^client\/workspace-tools\//,
        to: /^client\/original-storage\//,
        exemptions: [
          edgeRule("storage-api", "Workspace tools use the original storage transport API", {
            to: "client/original-storage/api.ts",
          }),
        ],
      },
    ),
    edgeRule("browser.navigation", "Route interpretation cannot import workbench or feature controllers", {
      from: /^client\/navigation\//,
      to: (to) => !to.startsWith("client/navigation/") && !to.startsWith("shared/"),
    }),
    edgeRule(
      "browser.settings-pages",
      "Settings page assembly is owned by application entry points, not feature implementations",
      {
        from: (from) =>
          !["client/settings-pages/", "client/application/", "client/composition/"].some((prefix) =>
            from.startsWith(prefix),
          ),
        to: /^client\/settings-pages\//,
        exemptions: [
          edgeRule("ambient-runtime-type", "The ambient browser declaration describes the lazy settings runtime", {
            from: "client/globals.d.ts",
            to: "client/settings-pages/runtime.ts",
            kinds: ["type"],
          }),
        ],
      },
    ),
    edgeRule("browser.application-assembly", "Reusable client modules cannot depend on application assembly", {
      from: (from) =>
        from.split("/")[0] === "client" &&
        !from.startsWith("client/application/") &&
        from !== clientCompositionEntry &&
        !from.startsWith("client/composition/"),
      to: /^client\/application\//,
    }),
    edgeRule("browser.bootstrap.authentication", "Browser boot modules can only be loaded by their entry points", {
      to: clientAuthEntry,
    }),
    edgeRule("browser.bootstrap.application", "Browser boot modules can only be loaded by their entry points", {
      to: clientAppEntry,
      exemptions: [
        edgeRule("authenticated-dynamic-entry", "The auth bootstrap lazy-loads the application entry", {
          from: clientAuthEntry,
          kinds: ["dynamic"],
        }),
      ],
    }),
    edgeRule("browser.composition-imports", "Client composition can only be used by the entry point", {
      from: (from) => from !== clientCompositionEntry && !from.startsWith("client/composition/"),
      to: /^client\/composition\//,
      exemptions: [
        edgeRule("bootstrap-entry", "The browser bootstrap rule governs access to the application entry", {
          to: clientAppEntry,
        }),
      ],
    }),
    edgeRule("browser.composition-root", "Only the client entry owns the composition root", {
      from: /^client(?:\/|$)/,
      to: clientCompositionEntry,
      exemptions: [edgeRule("app-entry", "The browser application entry owns composition", { from: clientAppEntry })],
    }),
    edgeRule(
      "browser.conversation-storage",
      "The repository accepts persistence by injection and shares policy without importing a concrete adapter",
      { from: "client/conversation-history/repository.ts", to: "client/conversation-history/cache.ts" },
    ),
    edgeRule("browser.application-contracts", "Application contracts cannot import a concrete feature implementation", {
      from: /^client\/contracts\//,
      to: (to) => !to.startsWith("client/contracts/") && !to.startsWith("shared/"),
      exemptions: [
        edgeRule("ambient-dom-contract", "The browser contracts can use the generated DOM declaration", {
          to: "client/core/dom-elements.d.ts",
        }),
      ],
    }),
    edgeRule(
      "executor.application-services",
      "The executor is a standalone process and cannot import application services",
      {
        from: /^executor\//,
        to: /^server(?:\/|$)/,
        exemptions: [
          edgeRule("process-log-sink", "The executor entry point shares the process log sink", {
            from: "executor/main.ts",
            to: "server/logging/rotating-file.ts",
          }),
        ],
      },
    ),
    edgeRule("document-worker.protocol", "Build workers depend only on their protocol and trusted engine scaffolds", {
      from: /^document-worker\//,
      to: (to) => !/^(?:document-worker|shared\/builds|shared\/build-protocol)\//.test(to),
      exemptions: [
        edgeRule("trusted-theme-scaffold", "The worker bootstrap validates the installed theme scaffold", {
          from: "document-worker/main.ts",
          to: "shared/build-theme-integration/trusted.ts",
        }),
      ],
    }),
    edgeRule("document-worker.engine-scaffold", "Engine adapters receive verified workspace inputs from the worker", {
      from: /^document-worker\/engines\//,
      to: (to) => to.split("/")[0] === "document-worker" && !to.startsWith("document-worker/engines/"),
    }),
    edgeRule(
      "document-worker.theme-scaffold",
      "Worker theme preparation is independent of engine adapters and composition",
      {
        from: /^document-worker\/themes\//,
        to: (to) => to.split("/")[0] === "document-worker" && !to.startsWith("document-worker/themes/"),
      },
    ),
    edgeRule(
      "build-theme.integration",
      "The installed theme codec is selected only at the application and execution boundaries",
      {
        from: (from) =>
          !from.startsWith("shared/build-theme-integration/") &&
          !/^server\/(?:application|plugins\/integration)\//.test(from),
        to: /^shared\/build-theme-integration\//,
        exemptions: [
          edgeRule(
            "execution-entrypoints",
            "Only the isolated executor and worker entries select the trusted theme codec",
            { from: (from) => ["executor/main.ts", "document-worker/main.ts"].includes(from) },
          ),
        ],
      },
    ),
    edgeRule("executor.isolated-entry", "Applications invoke the build executor over its portable protocol", {
      from: (from) => from.split("/")[0] !== "executor",
      to: /^executor(?:\/|$)/,
    }),
    edgeRule("document-worker.isolated-entry", "Only the isolated worker owns engine execution", {
      from: (from) => from.split("/")[0] !== "document-worker",
      to: /^document-worker(?:\/|$)/,
    }),
    edgeRule("server.protocol-codecs", "Protocol codecs cannot depend on authentication, services or adapters", {
      from: /^server\/protocol\//,
      to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/protocol/"),
    }),
    edgeRule("server.localization", "Message contracts cannot depend on HTTP or business services", {
      from: /^server\/i18n\//,
      to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/i18n/"),
    }),
    edgeRule(
      "documents.publication-workflow",
      "Documents own source revisions and cannot depend on publication workflows",
      { from: /^server\/documents\//, to: /^server\/publishing\// },
    ),
    edgeRule(
      "documents.editor-port",
      "Document editor ports depend only on portable source and working-copy contracts",
      { from: "server/documents/editor-port.ts", to: (to) => to.split("/")[0] !== "shared" },
    ),
    edgeRule(
      "documents.editor-routing",
      "Document HTTP handlers consume asynchronous ports rather than selecting file adapters",
      { from: "server/documents/editor-routes.ts", to: /^server\/documents\/files\// },
    ),
    edgeRule(
      "project-content.application-services",
      "Project content storage cannot depend on application services or request handling",
      {
        from: /^server\/project-content\//,
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/project-content/"),
        exemptions: [
          edgeRule("durable-file-writes", "Project content may use neutral file durability", {
            to: (to) => to === "server/fs/durability.ts",
          }),
        ],
      },
    ),
    edgeRule(
      "migration.offline-entry",
      "Offline content migration owns a separate entry point and cannot be an active application source fallback",
      {
        from: (from) => !from.startsWith("server/content-migration/"),
        to: (to) => to.startsWith("server/content-migration/") && to.split("/")[0] === "server",
      },
    ),
    edgeRule(
      "documents.file-application.legacy-bodies",
      "The active file application cannot acquire legacy body repositories or migration readers",
      {
        from: /^server\/documents\/files\//,
        to: (to) =>
          to.startsWith("server/documents/") &&
          !to.startsWith("server/documents/files/") &&
          /\/(?:[^/]+-)?(?:database|repository|service)\.ts$/.test(to),
      },
    ),
    edgeRule(
      "documents.file-application.migration",
      "The active file application cannot acquire legacy body repositories or migration readers",
      {
        from: /^server\/documents\/files\//,
        to: /^server\/project-content\/migration\//,
        exemptions: [
          edgeRule("portable-file-importer", "The file application can access the explicit file import adapter", {
            to: (to) => to.endsWith("/import-file.ts"),
          }),
        ],
      },
    ),
    edgeRule(
      "builds.runtime-ports",
      "Build execution monitoring consumes ports without document, template or concrete storage dependencies",
      {
        from: /^server\/builds\/runtime\//,
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/builds/runtime/"),
        exemptions: [
          edgeRule("build-ports", "Runtime monitoring consumes its authority, error and executor contracts", {
            to: (to) =>
              ["server/builds/errors.ts", "server/builds/authority.ts", "server/builds/executor-port.ts"].includes(to),
          }),
        ],
      },
    ),
    edgeRule(
      "templates.application-ports",
      "Template management composes native catalog ports without acquiring installers, HTTP handlers or concrete registry storage",
      {
        from: (from) => from.startsWith("server/templates/") && !from.startsWith("server/templates/integration/"),
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/templates/"),
        exemptions: [
          edgeRule("package-persistence", "Template storage uses neutral package persistence primitives", {
            from: /^server\/templates\/storage\//,
            to: /^server\/packages\//,
          }),
        ],
      },
    ),
    edgeRule(
      "templates.storage-adapters",
      "Template services receive storage ports rather than selecting databases or local paths",
      {
        from: (from) =>
          from.startsWith("server/templates/") && !/^server\/templates\/(?:integration|storage)\//.test(from),
        to: /^server\/templates\/storage\//,
      },
    ),
    edgeRule("templates.integration", "Template core cannot import HTTP or feature composition", {
      from: (from) => from.startsWith("server/templates/") && !from.startsWith("server/templates/integration/"),
      to: /^server\/templates\/integration\//,
    }),
    edgeRule(
      "templates.storage-contracts",
      "Template storage consumes contracts and errors without depending on application services",
      {
        from: /^server\/templates\/storage\//,
        to: (to) => to.startsWith("server/templates/") && !to.startsWith("server/templates/storage/"),
        exemptions: [
          edgeRule("template-record-ports", "Template storage implements the variant-specific registry contracts", {
            to: (to) =>
              [
                "server/templates/portable/ports.ts",
                "server/templates/portable/errors.ts",
                "server/templates/authoring/ports.ts",
                "server/templates/native/ports.ts",
              ].includes(to),
          }),
        ],
      },
    ),
    edgeRule(
      "plugins.application-ports",
      "Plugin approval and storage consume ports; only composition integrates application features",
      {
        from: (from) => from.startsWith("server/plugins/") && !from.startsWith("server/plugins/integration/"),
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/plugins/"),
        exemptions: [
          edgeRule("package-persistence", "Plugin storage uses neutral package persistence primitives", {
            from: /^server\/plugins\/storage\//,
            to: /^server\/packages\//,
          }),
        ],
      },
    ),
    edgeRule(
      "plugins.storage-adapters",
      "Plugin services receive storage ports rather than selecting databases or local paths",
      {
        from: (from) => from.startsWith("server/plugins/") && !/^server\/plugins\/(?:integration|storage)\//.test(from),
        to: /^server\/plugins\/storage\//,
      },
    ),
    edgeRule(
      "plugins.storage-contracts",
      "Plugin persistence cannot depend on approval workflows or application assembly",
      {
        from: /^server\/plugins\/storage\//,
        to: (to) => to.startsWith("server/plugins/") && !to.startsWith("server/plugins/storage/"),
        exemptions: [
          edgeRule("plugin-record-ports", "Plugin storage implements its feature port and errors", {
            to: (to) => ["server/plugins/ports.ts", "server/plugins/errors.ts"].includes(to),
          }),
        ],
      },
    ),
    edgeRule(
      "documents.plugin-installation",
      "Document and content services consume presentation catalog ports without owning plugin installation",
      {
        from: (from) => /^server\/(?:documents|builds|publishing)\//.test(from) && !from.includes("/integration/"),
        to: /^server\/plugins\//,
      },
    ),
    edgeRule(
      "connections.application-ports",
      "Connections receive identity and operation scopes through ports; only integration owns request authentication",
      {
        from: (from) => from.startsWith("server/connections/") && !from.startsWith("server/connections/integration/"),
        to: /^server\/(?:http|auth|documents|publishing|builds|delivery)\//,
      },
    ),
    edgeRule(
      "credentials.storage-contracts",
      "Credential storage consumes only neutral encryption contracts outside its own layer",
      {
        from: /^server\/connections\/credentials\//,
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/connections/credentials/"),
        exemptions: [
          edgeRule("encryption-contracts", "Credential storage can use neutral encryption contracts and errors", {
            to: (to) => ["server/security/crypto/contracts.ts", "server/security/crypto/errors.ts"].includes(to),
          }),
        ],
      },
    ),
    edgeRule(
      "oauth.provider-ports",
      "OAuth and account services consume provider ports; only connection composition selects a platform adapter",
      { from: /^server\/connections\/(?:oauth|accounts)\//, to: /^server\/connections\/adapters\// },
    ),
    edgeRule("crypto.file-key", "The cipher accepts a key provider and cannot depend on file storage or persistence", {
      from: "server/security/crypto/cipher.ts",
      to: "server/security/crypto/file-key.ts",
    }),
    edgeRule(
      "credentials.vault-ports",
      "The vault consumes credential store and encryption ports rather than concrete adapters",
      {
        from: "server/connections/credentials/vault.ts",
        to: (to) =>
          /^server\/connections\/credentials\/(?:mysql-)?repository\.ts$/.test(to) ||
          /^server\/security\/crypto\/(?:file-key|cipher)\.ts$/.test(to),
      },
    ),
    edgeRule(
      "crypto.persistence",
      "Credential encryption and key loading cannot depend on application or storage services",
      {
        from: /^server\/security\/crypto\//,
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/security/crypto/"),
      },
    ),
    edgeRule(
      "zip.package-primitives",
      "ZIP parsing cannot depend on storage adapters, feature manifests or application services",
      {
        from: /^server\/security\/zip\//,
        to: (to) => !to.startsWith("server/security/zip/") && !to.startsWith("shared/packages/"),
      },
    ),
    edgeRule(
      "packages.neutral-storage",
      "Neutral content storage cannot depend on package manifests, installers or application services",
      {
        from: /^server\/packages\//,
        to: (to) =>
          to.split("/")[0] === "server" && !to.startsWith("server/packages/") && !to.startsWith("server/security/zip/"),
        exemptions: [
          edgeRule("durable-file-writes", "Package storage may use neutral file durability", {
            to: (to) => to === "server/fs/durability.ts",
          }),
        ],
      },
    ),
    edgeRule(
      "package-sources.ingestion",
      "Source HTTP handlers consume intake use cases without selecting source databases, providers or file owners",
      {
        from: /^server\/package-sources\//,
        to: (to) => to.startsWith("server/packages/") && !to.startsWith("server/packages/ingestion/"),
        exemptions: [
          edgeRule("source-assembly", "Source feature composition selects its package adapters", {
            from: /\/feature\.ts$/,
          }),
        ],
      },
    ),
    edgeRule(
      "packages.shared-storage",
      "Neutral content storage shares byte, error and transaction primitives without feature contracts",
      {
        from: /^server\/packages\//,
        to: (to) => to.split("/")[0] === "shared" && !to.startsWith("shared/packages/"),
        exemptions: [
          edgeRule("storage-primitives", "Package storage uses neutral async, error and transaction primitives", {
            to: ["shared/async-value.ts", "shared/storage/session.ts", "shared/errors.js"],
          }),
        ],
      },
    ),
    edgeRule(
      "skills.application-ports",
      "Skill use cases consume ports; only storage uses neutral file IO and composition integrates application features",
      {
        from: (from) => from.startsWith("server/skills/") && !from.startsWith("server/skills/integration/"),
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/skills/"),
        exemptions: [
          edgeRule("package-persistence", "Skill storage uses neutral package persistence primitives", {
            from: /^server\/skills\/storage\//,
            to: /^server\/packages\//,
          }),
        ],
      },
    ),
    edgeRule("skills.storage-adapters", "Skill services cannot choose concrete databases or filesystem stores", {
      from: (from) => from.startsWith("server/skills/") && !/^server\/skills\/(?:storage|integration)\//.test(from),
      to: /^server\/skills\/storage\//,
    }),
    edgeRule("skills.storage-contracts", "Skill persistence cannot depend on installation or task orchestration", {
      from: /^server\/skills\/storage\//,
      to: (to) => to.startsWith("server/skills/") && !to.startsWith("server/skills/storage/"),
      exemptions: [
        edgeRule("skill-record-ports", "Skill storage implements skill record ports and errors", {
          to: (to) => ["server/skills/ports.ts", "server/skills/errors.ts"].includes(to),
        }),
      ],
    }),
    edgeRule("documents.build-workflow", "Documents cannot depend on build execution or artifact storage", {
      from: /^server\/documents\//,
      to: /^server\/builds\//,
    }),
    edgeRule("builds.document-source", "Builds consume immutable document snapshots through a source port", {
      from: (from) => from.startsWith("server/builds/") && !from.startsWith("server/builds/integration/"),
      to: /^server\/documents\//,
    }),
    edgeRule(
      "builds.executor-adapters",
      "Build services receive an executor port; composition installs deployment adapters",
      {
        from: (from) =>
          from.startsWith("server/builds/") &&
          !from.startsWith("server/builds/integration/") &&
          !from.startsWith("server/builds/adapters/"),
        to: /^server\/builds\/adapters\//,
      },
    ),
    edgeRule(
      "publishing.portable-transform",
      "Portable content transforms cannot depend on platform adapters, storage or transport",
      {
        from: /^server\/publishing\/content\//,
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/publishing/content/"),
      },
    ),
    edgeRule(
      "editorial.application-ports",
      "Editorial review consumes source and processor ports; only integration knows document storage or HTTP",
      {
        from: (from) => from.startsWith("server/editorial/") && !from.startsWith("server/editorial/integration/"),
        to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/editorial/"),
        exemptions: [
          edgeRule(
            "native-sql-session",
            "The editorial MySQL session uses neutral row decoding and transaction primitives",
            {
              from: "server/editorial/mysql-session.ts",
              to: (to) =>
                ["server/database/mysql-record-decoder.ts", "server/database/mysql-transaction-session.ts"].includes(
                  to,
                ),
            },
          ),
        ],
      },
    ),
    edgeRule("documents.editorial-workflow", "Document storage cannot depend on editorial workflows", {
      from: /^server\/documents\//,
      to: /^server\/editorial\//,
    }),
    edgeRule(
      "browser.document-editorial",
      "Document workspaces invoke editorial review through an injected action port",
      { from: /^client\/documents\//, to: /^client\/editorial\// },
    ),
    edgeRule(
      "publishing.document-source",
      "Publishing consumes documents through its source port and integration bridge",
      {
        from: (from) => from.startsWith("server/publishing/") && !from.startsWith("server/publishing/integration/"),
        to: /^server\/documents\//,
      },
    ),
    edgeRule(
      "publishing.adapters",
      "Publication services receive adapters through ports; only composition installs them",
      {
        from: (from) =>
          from.startsWith("server/publishing/") && !/^server\/publishing\/(?:adapters|integration)\//.test(from),
        to: /^server\/publishing\/adapters\//,
      },
    ),
    edgeRule(
      "publishing.request-auth",
      "Publication domain operations cannot depend on request routing or authentication",
      {
        from: (from) => from.startsWith("server/publishing/") && !from.startsWith("server/publishing/integration/"),
        to: /^server\/(?:http|auth)\//,
      },
    ),
    edgeRule("browser.document-publication", "Document editors invoke publishing through an injected action port", {
      from: /^client\/documents\//,
      to: /^client\/publishing\//,
    }),
    edgeRule("sources.delivery-workflow", "Sources and content transforms cannot depend on delivery workflows", {
      from: /^server\/(?:documents|builds|publishing)\//,
      to: /^server\/delivery\//,
    }),
    edgeRule(
      "delivery.storage-contracts",
      "Publication storage cannot depend on workflows, platform content or adapters",
      {
        from: /^server\/delivery\/storage\//,
        to: (to) => !to.startsWith("server/delivery/storage/"),
        exemptions: [
          edgeRule("workflow-store-type", "Delivery storage implements the workflow persistence type", {
            to: "server/delivery/workflow-storage-port.ts",
            kinds: ["type"],
          }),
          edgeRule(
            "workflow-record-contracts",
            "Delivery storage uses shared records, recovery rules, errors and transaction primitives",
            {
              to: (to) =>
                [
                  "server/delivery/errors.ts",
                  "server/delivery/digest.ts",
                  "shared/delivery/workflow.ts",
                  "shared/delivery/recovery.ts",
                  "shared/storage/session.ts",
                ].includes(to),
            },
          ),
        ],
      },
    ),
    edgeRule("delivery.application-ports", "Delivery consumes authorized sources and connections through ports", {
      from: (from) => from.startsWith("server/delivery/") && !from.startsWith("server/delivery/integration/"),
      to: (to) => to.split("/")[0] === "server" && !to.startsWith("server/delivery/"),
      exemptions: [
        edgeRule("durable-adapter-writes", "Delivery adapters can use neutral file durability", {
          from: /^server\/delivery\/adapters\//,
          to: (to) => to === "server/fs/durability.ts",
        }),
      ],
    }),
    edgeRule("delivery.platform-adapters", "Only delivery composition selects a concrete publication adapter", {
      from: (from) =>
        from.startsWith("server/delivery/") && !/^server\/delivery\/(?:integration|adapters)\//.test(from),
      to: /^server\/delivery\/adapters\//,
    }),
    edgeRule("browser.document-delivery", "Document and build views invoke delivery through an injected action port", {
      from: /^client\/(?:documents|builds)\//,
      to: /^client\/delivery\//,
    }),
    edgeRule(
      "server.domain-transports",
      "Domain and persistence modules cannot depend on transport controllers or native processes",
      { from: /^server\/(?:projects|conversation|review|workspace)\//, to: /^server\/(?:http|bridge)\// },
    ),
    edgeRule("auth.engine-workspace", "Authentication cannot depend on engine connections or workspace services", {
      from: /^server\/auth\//,
      to: /^server\/(?:bridge|conversation|workspace)\//,
    }),
    edgeRule("server.config-workspace", "Configuration must use path utilities rather than workspace services", {
      from: "server/config.ts",
      to: /^server\/workspace\//,
    }),
    edgeRule("terminal.process-owner", "The terminal worker owns a separate process boundary", {
      from: "server/terminal/worker.js",
      to: /^server(?:\/|$)/,
      exemptions: [
        edgeRule("worker-protocol", "The terminal worker shares its process protocol", {
          to: "server/terminal/protocol.js",
        }),
      ],
    }),
    edgeRule("composition.feature-peers", "Feature peers must be injected through named ports", {
      from: (from) => !from.startsWith("client/composition/"),
      kinds: ["runtime", "dynamic"],
      when: ({ features, from, to }) => features.has(from) && features.has(to),
    }),
  ];
}

export const externalImportRules = [
  edgeRule("external.feature-storage-io", "Feature composition receives persistence without using raw storage IO", {
    from: featuresWithInjectedPersistence,
    to: /^(?:bun(?::sqlite)?|(?:node:)?fs(?:\/promises)?)$/,
  }),
  edgeRule(
    "external.knowledge-workflow-io",
    "Knowledge workflows receive IO ports instead of selecting storage or transport",
    {
      from: /^server\/knowledge\/(?:tasks|review)\//,
      to: /^(?:bun:sqlite|node:(?:fs(?:\/.*)?|http|https|net|child_process|path))$/,
    },
  ),
  edgeRule("external.portable-runtime", "Portable client and shared contracts cannot import a server runtime", {
    from: /^(client|shared)\//,
    to: /^(node|bun):/,
  }),
  edgeRule("external.sqlite-document-bodies", "Only the explicit legacy importer may read SQLite document bodies", {
    from: /^server\/(?:documents\/files|project-content)\//,
    to: "bun:sqlite",
    exemptions: [
      edgeRule("legacy-importer", "The offline importer reads legacy SQLite document bodies", {
        from: /^server\/project-content\/migration\//,
      }),
    ],
  }),
  edgeRule("ai-core.external-import", "AI Core must be dependency-free", { from: /^ai-(?:core|twin)\// }),
];

export const moduleLocationRules = [
  edgeRule("browser.module-owner", "Browser modules must live in an owning directory", {
    from: /^client\/[^/]+$/,
    exemptions: [
      edgeRule("ambient-declarations", "The browser root holds its ambient declarations", {
        from: "client/globals.d.ts",
      }),
    ],
  }),
];
