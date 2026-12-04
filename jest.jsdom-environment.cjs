/**
 * Jest jsdom test environment
 * Uses the jsdom version from package.json instead of the older jsdom
 * major pinned by jest-environment-jsdom.
 */

const JSDOMEnvironment = require('@jest/environment-jsdom-abstract').default;
const jsdom = require('jsdom');

module.exports = class CustomJSDOMEnvironment extends JSDOMEnvironment {
  constructor(config, context) {
    super(config, context, jsdom);
  }
};
