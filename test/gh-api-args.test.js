/**********************************************************************
 * Copyright (C) 2026 Red Hat, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 ***********************************************************************/

// Tests for lib/hooks/gh-api-args.js: a gh api call's options read as pflag
// reads them. Each reading here is one a rule that matched words missed, and
// the call it missed wrote through the API.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parse } from '../lib/hooks/command-parse.js';
import { apiCall } from '../lib/hooks/gh-api-args.js';

const read = (line) => apiCall(parse(line)[0]);

describe('the method', () => {
  test('in every spelling pflag takes', () => {
    for (const line of ['gh api -X DELETE e', 'gh api -XDELETE e', 'gh api -X=DELETE e', 'gh api --method DELETE e', 'gh api --method=DELETE e']) {
      assert.equal(read(line).method, 'DELETE', line);
    }
  });

  test('inside a cluster of short options', () => {
    assert.equal(read('gh api -iX DELETE e').method, 'DELETE');
    assert.equal(read('gh api -iXDELETE e').method, 'DELETE');
    // A letter this table does not know is read as an option with no value,
    // so the ones after it are still read.
    assert.equal(read('gh api -zX DELETE e').method, 'DELETE');
  });

  test('the last one named, as gh keeps it', () => {
    assert.equal(read('gh api -X GET -X DELETE e').method, 'DELETE');
    assert.equal(read('gh api --method=DELETE e -X GET').method, 'GET');
  });

  test('none named', () => {
    assert.equal(read('gh api repos/o/r').method, null);
  });
});

describe('the fields and the body', () => {
  test('-f, -F, --raw-field, --field, joined or apart, and in a cluster', () => {
    assert.deepEqual(read('gh api e -f a=1 -Fb=2 --raw-field c=3 --field=d=4 -if e=5').fields, ['a=1', 'b=2', 'c=3', 'd=4', 'e=5']);
  });

  test('--input names the body', () => {
    assert.equal(read('gh api e --input body.json').input, 'body.json');
    assert.equal(read('gh api e --input=-').input, '-');
    assert.equal(read('gh api e').input, null);
  });
});

describe('the endpoint', () => {
  test('the first word no option takes', () => {
    assert.equal(read('gh api -H "Accept: x" -X GET repos/o/r -f a=b').endpoint, 'repos/o/r');
    assert.equal(read('gh api --paginate repos/o/r').endpoint, 'repos/o/r');
    assert.equal(read('gh api -- -odd').endpoint, '-odd');
  });

  // An option that takes a value takes the next word whatever it starts with.
  test('the value of an option is no option, and no endpoint', () => {
    const call = read('gh api --jq -XDELETE -q -fx repos/o/r');
    assert.equal(call.method, null);
    assert.deepEqual(call.fields, []);
    assert.equal(call.endpoint, 'repos/o/r');
  });
});
