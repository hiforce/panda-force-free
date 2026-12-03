import { createApplicationSQLiteConnections } from "../../src/server/application/publication-connections.js";
import { SocialAccountService } from "../../src/server/connections/accounts/service.js";

declare const options: Parameters<typeof createApplicationSQLiteConnections>[0];
createApplicationSQLiteConnections({ ...options, requireProject: () => undefined });
// @ts-expect-error SQLite project guards cannot suspend the transaction.
createApplicationSQLiteConnections({ ...options, requireProject: async () => {} });

declare const syncArguments: ConstructorParameters<typeof SocialAccountService<"sync">>;
declare const pending: PromiseLike<undefined>;
const [mode, transactions, store, secrets, cipher, providers] = syncArguments;
// @ts-expect-error Thenable results would also defer the project check.
new SocialAccountService(mode, transactions, store, secrets, cipher, providers, () => pending);
