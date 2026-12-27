const {
  BlobServiceClient,
  BlobSASPermissions,
  SASProtocol,
  StorageSharedKeyCredential,
  generateBlobSASQueryParameters
} = require("@azure/storage-blob");
const { QueueServiceClient } = require("@azure/storage-queue");
const config = require("./env");

let state = null;

function parseConnectionString(connStr) {
  const map = {};
  for (const part of connStr.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      map[part.slice(0, idx)] = part.slice(idx + 1);
    }
  }
  return map;
}

function getStorage() {
  if (state) return state;
  if (!config.storage.connectionString) {
    throw new Error("Storage credentials missing (AZURE_STORAGE_CONNECTION_STRING).");
  }
  const parsed = parseConnectionString(config.storage.connectionString);
  const accountName = parsed.AccountName;
  const accountKey = parsed.AccountKey;
  if (!accountName || !accountKey) {
    throw new Error("Invalid AZURE_STORAGE_CONNECTION_STRING: AccountName or AccountKey missing.");
  }

  const blobServiceClient = BlobServiceClient.fromConnectionString(config.storage.connectionString);
  const queueServiceClient = QueueServiceClient.fromConnectionString(config.storage.connectionString);
  const sharedKeyCredential = new StorageSharedKeyCredential(accountName, accountKey);

  state = {
    accountName,
    sharedKeyCredential,
    blobServiceClient,
    jobsQueueClient: queueServiceClient.getQueueClient(config.storage.jobsQueue)
  };
  return state;
}

function createBlobSasUrl({ containerName, blobName, permissions, expiresMinutes, contentType }) {
  const { accountName, sharedKeyCredential } = getStorage();
  const startsOn = new Date(Date.now() - 5 * 60 * 1000);
  const expiresOn = new Date(Date.now() + expiresMinutes * 60 * 1000);

  const sasOptions = {
    containerName,
    blobName,
    permissions: BlobSASPermissions.parse(permissions),
    startsOn,
    expiresOn,
    protocol: SASProtocol.Https
  };
  if (contentType) sasOptions.contentType = contentType;

  const sas = generateBlobSASQueryParameters(sasOptions, sharedKeyCredential).toString();
  return `https://${accountName}.blob.core.windows.net/${containerName}/${encodeURIComponent(blobName)}?${sas}`;
}

function hydrateVideoUrls(video) {
  if (!video) return null;
  const out = { ...video };
  if (video.processedBlobName && config.storage.connectionString) {
    out.videoUrl = createBlobSasUrl({
      containerName: config.storage.processedContainer,
      blobName: video.processedBlobName,
      permissions: "r",
      expiresMinutes: 120
    });
  }
  if (video.thumbnailBlobName && config.storage.connectionString) {
    out.thumbnailUrl = createBlobSasUrl({
      containerName: config.storage.thumbnailsContainer,
      blobName: video.thumbnailBlobName,
      permissions: "r",
      expiresMinutes: 120
    });
  }
  return out;
}

async function rawBlobExists(blobName) {
  const { blobServiceClient } = getStorage();
  const client = blobServiceClient
    .getContainerClient(config.storage.rawContainer)
    .getBlobClient(blobName);
  return client.exists();
}

async function deleteBlobIfExists(containerName, blobName) {
  if (!blobName) return;
  const { blobServiceClient } = getStorage();
  const client = blobServiceClient.getContainerClient(containerName).getBlobClient(blobName);
  await client.deleteIfExists();
}

async function enqueueVideoJob(payload) {
  const { jobsQueueClient } = getStorage();
  const message = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
  await jobsQueueClient.sendMessage(message);
}

module.exports = {
  createBlobSasUrl,
  hydrateVideoUrls,
  rawBlobExists,
  deleteBlobIfExists,
  enqueueVideoJob
};
