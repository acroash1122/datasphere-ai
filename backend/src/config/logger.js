/**
 * Winston application logger (plan Phase 4 — operational logs, NOT the audit
 * trail; audit events are business records in the audit_events table).
 *
 *   JSON lines, one object per log call.
 *   development → coloured console + daily-rotating file in backend/logs/
 *   production  → console (JSON) + daily-rotating file
 *   test        → silent unless LOG_TESTS=on (a LOG_LEVEL in .env must not
 *                 make the Jest output noisy)
 *
 * Every entry passes through a redaction format that masks passwords,
 * postgres://user:pass@ URIs, JWTs (eyJ...) and 'Bearer <token>' values —
 * in the message AND in any metadata object.
 *
 *   const logger = require('../config/logger');
 *   logger.error('Create connection error', { err });
 */
const path    = require('path');
const winston = require('winston');
const { MASK, isSecretKey, redactString, redactValue } = require('../utils/redact');
require('dotenv').config();

const env      = process.env.NODE_ENV || 'development';
const LOG_DIR  = process.env.LOG_DIR || path.join(__dirname, '..', '..', 'logs');
const isTest   = env === 'test';
const level    = process.env.LOG_LEVEL || (env === 'development' ? 'debug' : 'info');

// Mask secrets in the message and every metadata field
const redact = winston.format((info) => {
  for (const key of Object.keys(info)) {
    if (key === 'level' || key === 'timestamp') continue;
    if (isSecretKey(key)) { info[key] = MASK; continue; }
    info[key] = typeof info[key] === 'string' ? redactString(info[key]) : redactValue(info[key]);
  }
  return info;
});

const jsonLine = winston.format.combine(
  winston.format.timestamp(),
  redact(),
  winston.format.json(),
);

const transports = [];

if (!isTest || process.env.LOG_TESTS === 'on') {
  transports.push(new winston.transports.Console({
    format: env === 'development'
      ? winston.format.combine(winston.format.timestamp(), redact(), winston.format.colorize(),
          winston.format.printf(({ timestamp, level: lvl, message, ...meta }) => {
            const rest = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
            return `${timestamp} ${lvl} ${message}${rest}`;
          }))
      : jsonLine,
  }));
}

if (!isTest && process.env.LOG_TO_FILE !== 'off') {
  // Loaded lazily so tests never create a logs/ folder
  require('winston-daily-rotate-file');
  transports.push(new winston.transports.DailyRotateFile({
    dirname:       LOG_DIR,
    filename:      'datasphere-%DATE%.log',
    datePattern:   'YYYY-MM-DD',
    maxFiles:      process.env.LOG_MAX_FILES || '14d',
    maxSize:       '20m',
    zippedArchive: false,
    format:        jsonLine,
  }));
}

const logger = winston.createLogger({
  level,
  format: jsonLine,
  transports,
  silent: transports.length === 0,
  exitOnError: false,
});

module.exports = logger;
