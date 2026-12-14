<?php

use App\Enums\TransactionType;
use App\Models\Account;
use App\Models\User;
use App\Services\BankingService;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Contracts\Http\Kernel as HttpKernel;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;

require dirname(__DIR__, 2).'/vendor/autoload.php';
$app = require dirname(__DIR__, 2).'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

$driver = config('database.default');
$connection = config("database.connections.{$driver}", []);

if (! $app->environment('testing') || $app->configurationIsCached()
    || ! in_array($driver, ['mysql', 'pgsql'], true)
    || ($connection['database'] ?? null) !== 'mvp_bank_test'
    || ! empty($connection['url'])
    || ! empty($connection['direct'])) {
    throw new RuntimeException('The banking worker may only use the dedicated MySQL or PostgreSQL test database without URL or direct overrides.');
}

$payload = json_decode($argv[1], true, flags: JSON_THROW_ON_ERROR);
DB::statement($driver === 'pgsql' ? "SET lock_timeout = '10s'" : 'SET SESSION innodb_lock_wait_timeout = 10');

if ($payload['operation'] === 'login') {
    $kernel = $app->make(HttpKernel::class);
    $request = Request::create('/api/v1/auth/login', 'POST', server: [
        'CONTENT_TYPE' => 'application/json',
        'HTTP_ACCEPT' => 'application/json',
    ], content: json_encode($payload['credentials'], JSON_THROW_ON_ERROR));
    $response = $kernel->handle($request);
    echo json_encode(['status' => $response->getStatusCode()], JSON_THROW_ON_ERROR);
    $kernel->terminate($request, $response);

    exit;
}

try {
    $service = $app->make(BankingService::class);
    $user = User::findOrFail($payload['user_id']);
    if ($payload['operation'] === 'open') {
        $record = $service->openAccount($user, 'EGP');
    } else {
        $record = $service->execute(
            $user,
            Account::findOrFail($payload['account_id']),
            TransactionType::from($payload['operation']),
            $payload['amount'],
            $payload['key'],
            $payload['destination'] ?? null,
        );
    }
    echo json_encode(['status' => $record->wasRecentlyCreated ? 201 : 200, 'reference' => $record->reference], JSON_THROW_ON_ERROR);
} catch (HttpExceptionInterface $exception) {
    echo json_encode(['status' => $exception->getStatusCode(), 'message' => $exception->getMessage()], JSON_THROW_ON_ERROR);
}
