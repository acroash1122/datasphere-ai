const { MongoClient } = require('mongodb');
const { CONNECT_TIMEOUT_MS, isHostAllowed } = require('./connectionConfig');
const { extractMongoSchema } = require('./mongoSchemaExtractor');

const HOST_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

async function withMongoDatabase({
  host, port, database_name, db_username, password, ssl, authSource = database_name,
}, operation) {
  const portNumber = Number(port);
  if (typeof host !== 'string' || host.length > 253 || !HOST_PATTERN.test(host) ||
      !Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
    throw new Error('Enter a valid MongoDB hostname and port.');
  }
  if (!isHostAllowed(host)) {
    throw new Error('Connections to this host are not allowed.');
  }

  const client = new MongoClient(`mongodb://${host}:${portNumber}`, {
    auth: { username: db_username, password },
    authSource,
    tls: ssl === true,
    directConnection: true,
    connectTimeoutMS: CONNECT_TIMEOUT_MS,
    serverSelectionTimeoutMS: CONNECT_TIMEOUT_MS,
  });

  try {
    await client.connect();
    return await operation(client.db(database_name));
  } finally {
    await client.close();
  }
}

function inspectMongoConnection(config) {
  return withMongoDatabase(config, extractMongoSchema);
}

function countMongoDocuments(config, collectionName, status) {
  return withMongoDatabase(config, database =>
    database.collection(collectionName).countDocuments(status ? { status } : {}, { maxTimeMS: 5000 }),
  );
}

function sumMongoSalesByRegion(config) {
  return withMongoDatabase(config, database =>
    database.collection('orders').aggregate([
      { $match: { status: { $in: ['completed', 'shipped'] } } },
      { $group: { _id: '$region', total_sales: { $sum: '$total' } } },
      { $sort: { _id: 1 } },
      { $limit: 101 },
    ], { maxTimeMS: 5000 }).toArray(),
  );
}

function runMongoAggregation(config, { collection, pipeline }) {
  return withMongoDatabase(config, database =>
    database.collection(collection).aggregate(pipeline, { maxTimeMS: 5000 }).toArray(),
  );
}

module.exports = { inspectMongoConnection, countMongoDocuments, sumMongoSalesByRegion, runMongoAggregation };
