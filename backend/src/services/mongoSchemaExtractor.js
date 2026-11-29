async function extractMongoSchema(database) {
  const collections = await database
    .listCollections({}, { nameOnly: true, authorizedCollections: true })
    .toArray();

  return {
    collections: collections.map(({ name }) => ({ name })),
    extracted_at: new Date().toISOString(),
  };
}

module.exports = { extractMongoSchema };
