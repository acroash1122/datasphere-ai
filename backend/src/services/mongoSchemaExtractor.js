const SAMPLE_SIZE = 20;
const MAX_SAMPLED_COLLECTIONS = 25;

function fieldType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Date) return 'date';
  if (typeof value === 'object' && value._bsontype) return value._bsontype;
  return typeof value;
}

async function extractMongoSchema(database) {
  const entries = await database
    .listCollections({}, { nameOnly: true, authorizedCollections: true })
    .toArray();

  const collections = entries
    .map(({ name }) => ({ name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const collection of collections.slice(0, MAX_SAMPLED_COLLECTIONS)) {
    const documents = await database.collection(collection.name)
      .find({}, { maxTimeMS: 2000 })
      .limit(SAMPLE_SIZE)
      .toArray();

    const fields = new Map();
    for (const document of documents) {
      for (const [name, value] of Object.entries(document)) {
        if (!fields.has(name)) fields.set(name, new Set());
        fields.get(name).add(fieldType(value));
      }
    }

    collection.fields = [...fields]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, types]) => ({ name, types: [...types].sort() }));
  }

  return { collections, extracted_at: new Date().toISOString() };
}

module.exports = { extractMongoSchema };
