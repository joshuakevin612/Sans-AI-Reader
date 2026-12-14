#!/usr/bin/env node
// Prints the current Sans AI extension version from the Chrome Web Store.
import { fetchCrx } from '../core/templates.js';
console.log((await fetchCrx()).version);
