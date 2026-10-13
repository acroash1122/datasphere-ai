const axios = require('axios');

/**
 * Calls the FastAPI AI Pipeline microservice
 * @param {string} userPrompt - The user's natural language question
 * @param {object} schemaJson - The cached schema JSON from SchemaCache
 * @param {string} connectionId - The connection UUID
 * @returns {object} AI pipeline result
 */
async function callAIPipeline(userPrompt, schemaJson, connectionId) {
  const response = await axios.post(
    `${process.env.AI_SERVICE_URL}/pipeline/run`,
    {
      user_prompt:   userPrompt,
      schema_json:   schemaJson,
      connection_id: connectionId,
    },
    {
      headers: { 'x-service-key': process.env.AI_SERVICE_SECRET },
      timeout: 30000,  // 30 second timeout
    }
  );
  return response.data;
}

module.exports = { callAIPipeline };
