'use strict';
// Commands written in the registry run with the user's rights, so none of them runs
// until the user has seen the exact text and agreed. Approval is tied to a hash of the
// agent id, the kind and the command: change one character and the question comes back.
const crypto = require('crypto');
const { readJson, writeAtomic } = require('./store');

function fingerprint(agentId, kind, command) {
  return crypto.createHash('sha256').update(JSON.stringify([agentId, kind, command])).digest('hex');
}

class TrustStore {
  constructor(file) {
    this.file = file;
    const saved = readJson(file, []);
    this.approved = new Set(Array.isArray(saved) ? saved.filter((x) => typeof x === 'string') : []);
  }
  isApproved(agentId, kind, command) { return this.approved.has(fingerprint(agentId, kind, command)); }
  approve(agentId, kind, command) {
    this.approved.add(fingerprint(agentId, kind, command));
    this.#save();
  }
  clear() { this.approved.clear(); this.#save(); }
  get size() { return this.approved.size; }
  #save() { writeAtomic(this.file, JSON.stringify([...this.approved], null, 2) + '\n'); }
}

module.exports = { TrustStore, fingerprint };
