import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ApiError,
    request,
    readSession,
    saveSession,
    readPending,
    savePending,
    submitMoneyOperation,
    resolveUnreadablePending,
} from '../../resources/js/api.ts';

function storage() {
    const values = new Map();
    return {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: (key) => values.delete(key),
    };
}

test('sends exact decimal strings and the same request key on an explicit retry', async (t) => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        calls.push({ url, options });
        if (calls.length === 1) throw new TypeError('Network failure');
        return new Response(
            JSON.stringify({ data: { reference: 'receipt' } }),
            { status: 200 },
        );
    });
    const body = { amount: '92233720368547758.07' };
    await assert.rejects(
        request('/accounts/example/deposits', 'token', body, 'original-key'),
        (error) => error instanceof ApiError && error.status === 0,
    );
    assert.equal(calls.length, 1);
    const response = await request(
        '/accounts/example/deposits',
        'token',
        body,
        'original-key',
    );
    assert.equal(response.data.reference, 'receipt');
    assert.equal(calls[0].options.body, calls[1].options.body);
    assert.equal(calls[1].options.headers['Idempotency-Key'], 'original-key');
    assert.equal(calls[1].options.headers.Authorization, 'Bearer token');
    assert.equal(
        JSON.parse(calls[1].options.body).amount,
        '92233720368547758.07',
    );
});

test('preserves field errors for an unsuccessful money request', async (t) => {
    t.mock.method(
        globalThis,
        'fetch',
        async () =>
            new Response(
                JSON.stringify({
                    message: 'Invalid amount.',
                    errors: { amount: ['Enter an amount greater than zero.'] },
                }),
                { status: 422 },
            ),
    );
    await assert.rejects(
        request('/accounts/example/deposits', 'token', { amount: '0' }, 'key'),
        (error) =>
            error.status === 422 &&
            error.errors.amount[0] === 'Enter an amount greater than zero.',
    );
});

test('an unreadable success remains uncertain so a transfer can be retried safely', async (t) => {
    t.mock.method(
        globalThis,
        'fetch',
        async () => new Response('<html>Gateway error</html>', { status: 200 }),
    );
    await assert.rejects(
        request(
            '/accounts/example/transfers',
            'token',
            { amount: '20.00' },
            'key',
        ),
        (error) => error.status === 0,
    );
});

test('expired authentication triggers sign-in recovery', async (t) => {
    const original = globalThis.window;
    const events = [];
    globalThis.window = {
        dispatchEvent: (event) => events.push({ type: event.type, token: event.detail }),
    };
    t.after(() => {
        globalThis.window = original;
    });
    t.mock.method(
        globalThis,
        'fetch',
        async () =>
            new Response(JSON.stringify({ message: 'Unauthenticated.' }), {
                status: 401,
            }),
    );
    await assert.rejects(
        request('/accounts', 'expired-token'),
        (error) => error.status === 401,
    );
    assert.deepEqual(events, [{ type: 'bank:session-expired', token: 'expired-token' }]);
});

test('pending operations survive reloads and remain scoped to their owner', (t) => {
    const original = globalThis.sessionStorage;
    globalThis.sessionStorage = storage();
    t.after(() => {
        globalThis.sessionStorage = original;
    });
    const operation = {
        account: '11111111-1111-4111-8111-111111111111',
        currency: 'EGP',
        kind: 'transfer',
        key: 'original-key',
        body: { amount: '50.00', destination_account: '22222222-2222-4222-8222-222222222222' },
    };
    savePending(1, operation);
    assert.deepEqual(readPending(1), operation);
    assert.equal(readPending(2), null);
    savePending(1, null);
    assert.equal(readPending(1), null);
});

test('expired or malformed stored sessions do not restore access', (t) => {
    const original = globalThis.sessionStorage;
    globalThis.sessionStorage = storage();
    t.after(() => {
        globalThis.sessionStorage = original;
    });
    saveSession({
        access_token: 'expired',
        user: { id: 1, name: 'Customer', email: 'customer@example.test', role: 'customer' },
        expires_at: '2000-01-01T00:00:00Z',
    });
    assert.equal(readSession(), null);
    sessionStorage.setItem('mvp-bank.session', '{broken');
    assert.equal(readSession(), null);
    saveSession({
        access_token: 'current',
        user: { id: 1, name: 'Customer', email: 'customer@example.test', role: 'customer' },
        expires_at: '2099-01-01T00:00:00Z',
    });
    assert.equal(readSession().access_token, 'current');
    saveSession(null);
    assert.equal(readSession(), null);
});

function moneyAttempt(t) {
    const original = globalThis.sessionStorage;
    globalThis.sessionStorage = storage();
    t.after(() => { globalThis.sessionStorage = original; });
    const session = {
        access_token: 'test-token',
        expires_at: '2099-01-01T00:00:00Z',
        user: { id: 1, name: 'Customer', email: 'customer@example.test', role: 'customer' },
    };
    const operation = {
        account: '11111111-1111-4111-8111-111111111111',
        currency: 'EGP',
        kind: 'transfer',
        key: 'original-operation-key',
        body: { amount: '50.00', destination_account: '22222222-2222-4222-8222-222222222222' },
    };
    const receipt = {
        reference: '33333333-3333-4333-8333-333333333333',
        type: 'transfer', currency: 'EGP', amount: '50.00',
        source_account: operation.account,
        destination_account: operation.body.destination_account,
        created_at: '2026-09-28T10:00:00Z',
    };
    return { session, operation, receipt };
}

test('a lost transfer response followed by throttling replays one operation after reload', async (t) => {
    const { session, operation, receipt } = moneyAttempt(t);
    const ledger = new Map();
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        calls.push({ url, options });
        const key = options.headers['Idempotency-Key'];
        if (calls.length === 2) return Response.json({ message: 'Too many attempts.' }, { status: 429 });
        if (!ledger.has(key)) ledger.set(key, receipt);
        if (calls.length === 1) throw new TypeError('Response lost after commit');
        return Response.json({ data: ledger.get(key) });
    });

    await assert.rejects(submitMoneyOperation(session, operation));
    await assert.rejects(submitMoneyOperation(session, readPending(1)), (error) => error.status === 429);
    const restored = readPending(1);
    assert.deepEqual(restored, operation);
    assert.deepEqual(await submitMoneyOperation(session, restored), receipt);
    assert.equal(readPending(1), null);
    assert.equal(ledger.size, 1);
    assert.equal(calls.length, 3);
    for (const call of calls) {
        assert.equal(call.options.headers['Idempotency-Key'], 'original-operation-key');
        assert.equal(call.options.body, JSON.stringify(operation.body));
    }
});

for (const status of [403, 404, 408, 429, 500, 503]) {
    test(`HTTP ${status} keeps a money attempt available for safe recovery`, async (t) => {
        const { session, operation } = moneyAttempt(t);
        t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Request rejected.' }, { status }));
        await assert.rejects(submitMoneyOperation(session, operation), (error) => error.status === status);
        assert.deepEqual(readPending(1), operation);
    });
}

for (const status of [409, 422]) {
    test(`a JSON application rejection ${status} releases the rejected money attempt`, async (t) => {
        const { session, operation } = moneyAttempt(t);
        t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Operation rejected.', errors: {} }, { status, headers: { 'X-Bank-Rejection': '1' } }));
        await assert.rejects(submitMoneyOperation(session, operation), (error) => error.status === status);
        assert.equal(readPending(1), null);
    });
    test(`an unrecognized gateway response ${status} does not discard a money attempt`, async (t) => {
        const { session, operation } = moneyAttempt(t);
        t.mock.method(globalThis, 'fetch', async () => new Response('<html>Gateway response</html>', { status }));
        await assert.rejects(submitMoneyOperation(session, operation));
        assert.deepEqual(readPending(1), operation);
    });
    test(`a JSON intermediary response ${status} with a message retains the original request key`, async (t) => {
        const { session, operation } = moneyAttempt(t);
        t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Intermediary rejection.', errors: { amount: ['Intermediary error'] } }, { status }));
        await assert.rejects(submitMoneyOperation(session, operation), (error) =>
            error.status === status && error.errors.amount[0] === 'Intermediary error');
        assert.deepEqual(readPending(1), operation);
    });
}

for (const body of [null, {}, { data: {} }, { data: { reference: 'wrong-receipt' } }]) {
    test(`an incomplete success receipt retains the pending operation: ${JSON.stringify(body)}`, async (t) => {
        const { session, operation } = moneyAttempt(t);
        t.mock.method(globalThis, 'fetch', async () => Response.json(body));
        await assert.rejects(submitMoneyOperation(session, operation));
        assert.deepEqual(readPending(1), operation);
    });
}

test('a receipt for different money details never resolves the pending operation', async (t) => {
    const { session, operation, receipt } = moneyAttempt(t);
    t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { ...receipt, amount: '60.00' } }));
    await assert.rejects(submitMoneyOperation(session, operation));
    assert.deepEqual(readPending(1), operation);
});

test('unavailable browser storage prevents sending an unpersisted money request', async (t) => {
    const { session, operation } = moneyAttempt(t);
    globalThis.sessionStorage.setItem = () => { throw new Error('Quota exceeded'); };
    const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Must not send'); });
    await assert.rejects(submitMoneyOperation(session, operation), /No new money request was sent/);
    assert.equal(fetch.mock.callCount(), 0);
});

for (const value of ['{broken', 'null', '{}', '{"kind":"transfer"}', '{"body":{"amount":"NaN"}}']) {
    test(`invalid pending storage fails closed without discarding data: ${value}`, (t) => {
        moneyAttempt(t);
        sessionStorage.setItem('mvp-bank.pending.1', value);
        assert.equal(readPending(1), 'unreadable');
        assert.equal(sessionStorage.getItem('mvp-bank.pending.1'), value);
    });
}

test('a stored session without a complete user profile is not restored', (t) => {
    const { session } = moneyAttempt(t);
    saveSession({ ...session, user: { id: 1 } });
    assert.equal(readSession(), null);
});

test('a mismatched receipt currency keeps the original operation for recovery', async (t) => {
    const { session, operation, receipt } = moneyAttempt(t);
    t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { ...receipt, currency: 'USD' } }));
    await assert.rejects(submitMoneyOperation(session, operation));
    assert.deepEqual(readPending(1), operation);
});

test('unreadable pending data is cleared only after explicit confirmation', (t) => {
    moneyAttempt(t);
    sessionStorage.setItem('mvp-bank.pending.1', '{broken');
    assert.equal(resolveUnreadablePending(1, () => false), false);
    assert.equal(sessionStorage.getItem('mvp-bank.pending.1'), '{broken');
    assert.equal(resolveUnreadablePending(1, () => true), true);
    assert.equal(readPending(1), null);
});

test('the resolution action cannot clear a readable pending operation', (t) => {
    const { operation } = moneyAttempt(t);
    savePending(1, operation);
    assert.equal(resolveUnreadablePending(1, () => { throw new Error('Must not ask to clear readable data'); }), false);
    assert.deepEqual(readPending(1), operation);
});

test('legacy pending data without currency requires explicit resolution', (t) => {
    const { operation } = moneyAttempt(t);
    const { currency, ...legacy } = operation;
    sessionStorage.setItem('mvp-bank.pending.1', JSON.stringify(legacy));
    assert.equal(readPending(1), 'unreadable');
    assert.deepEqual(JSON.parse(sessionStorage.getItem('mvp-bank.pending.1')), legacy);
});

for (const kind of ['deposit', 'withdrawal']) {
    test(`a valid ${kind} receipt resolves its pending operation`, async (t) => {
        const { session, operation, receipt } = moneyAttempt(t);
        const attempt = { ...operation, kind, body: { amount: '50.00' } };
        const result = { ...receipt, type: kind,
            source_account: kind === 'deposit' ? null : operation.account,
            destination_account: kind === 'withdrawal' ? null : operation.account };
        t.mock.method(globalThis, 'fetch', async () => Response.json({ data: result }));
        assert.deepEqual(await submitMoneyOperation(session, attempt), result);
        assert.equal(readPending(1), null);
    });
}
