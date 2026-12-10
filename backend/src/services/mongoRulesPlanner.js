// Compatibility facade for existing direct shortcuts and the pure grammar.
const { interpretMongoQuestion, reviewMongoPlan } = require('./mongoGrammar');

// A copied question may include matching quotation marks around the whole
// sentence. Strip only that wrapper; quoted values and extra constraints inside
// the question remain untouched.
function normalizeQuestion(question) {
  const text = question.trim();
  const pairs = new Map([['"', '"'], ["'", "'"], ['\u201c', '\u201d'], ['\u2018', '\u2019']]);
  return text.length >= 2 && pairs.get(text[0]) === text.at(-1)
    ? text.slice(1, -1).trim() : text;
}

// Existing shortcuts retain their execution/audit format, including the
// completed + shipped status set for the special sales-by-region question.
function matchDirectMongoRule(question, schema) {
  question = normalizeQuestion(question);
  const match = /^how many\s+(.+?)\s+are\s+(there|completed|pending|shipped|cancelled)\??$/i.exec(question.trim());
  const salesByRegion = /^(?:show\s+)?total\s+sales\s+by\s+region[.?!]?$/i.test(question.trim());
  const collectionName = salesByRegion ? 'orders' : match?.[1].trim();
  const collection = schema?.collections?.find(({ name }) => name === collectionName);
  if (!salesByRegion && !collection) return null;
  const requestedStatus = match?.[2].toLowerCase();
  return { collection, salesByRegion, statusFilter: requestedStatus === 'there' ? undefined : requestedStatus };
}

function planMongoRules(question, schema) {
  return interpretMongoQuestion(normalizeQuestion(question), schema);
}

module.exports = { planMongoRules, matchDirectMongoRule, reviewMongoPlan };
