const { CosmosClient, ConnectionMode } = require("@azure/cosmos");
const config = require("./env");

let client = null;
let containers = null;

function initCosmos() {
  if (containers) return containers;
  if (!config.cosmos.endpoint || !config.cosmos.key) {
    throw new Error("Cosmos DB credentials missing (AZURE_COSMOS_ENDPOINT / AZURE_COSMOS_KEY).");
  }

  client = new CosmosClient({
    endpoint: config.cosmos.endpoint,
    key: config.cosmos.key,
    connectionPolicy: {
      connectionMode: ConnectionMode.Gateway,
      requestTimeout: 10000,
      enableEndpointDiscovery: true,
      retryOptions: {
        maxRetryAttemptOnThrottledRequests: 9,
        maxWaitTimeInSeconds: 30,
        fixedRetryIntervalInMilliseconds: 0
      }
    }
  });

  const db = client.database(config.cosmos.database);
  containers = {
    users: db.container("users"),
    videos: db.container("videos"),
    comments: db.container("comments"),
    likes: db.container("likes")
  };
  return containers;
}

function getContainers() {
  return initCosmos();
}

module.exports = { initCosmos, getContainers };
