// A name containing "test" alone is not authorization to erase a database.
module.exports = async function assertDisposable(sequelize) {
  const id = process.env.DATASPHERE_TEST_RUN_ID;
  if (!id || !/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('Missing isolated test run ID. Use scripts/test-run.cjs setup (docs/TESTING.md).');
  const [rows] = await sequelize.query("SELECT current_database() AS name, shobj_description(oid, 'pg_database') AS marker FROM pg_database WHERE datname=current_database()");
  if (rows[0]?.name !== process.env.TEST_DB_NAME || rows[0]?.marker !== `datasphere-test:${id}`) {
    throw new Error('Refusing destructive test setup: database ownership marker/target does not match this run.');
  }
};
