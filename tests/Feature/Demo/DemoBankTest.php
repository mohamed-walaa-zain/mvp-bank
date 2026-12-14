<?php

namespace Tests\Feature\Demo;

use App\Models\Account;
use App\Models\Transaction;
use App\Models\User;
use App\Services\DemoBankService;
use Illuminate\Foundation\Testing\LazilyRefreshDatabase;
use Tests\TestCase;

class DemoBankTest extends TestCase
{
    use LazilyRefreshDatabase;

    public function test_demo_entry_is_not_available_unless_demo_mode_is_on(): void
    {
        config(['demo.enabled' => false]);

        $this->postJson('/api/v1/auth/demo')->assertNotFound();
        $this->assertDatabaseCount('users', 0);
    }

    public function test_visitors_enter_their_own_sandbox_with_an_exact_history(): void
    {
        config(['demo.enabled' => true]);

        $response = $this->postJson('/api/v1/auth/demo')->assertCreated()
            ->assertJsonPath('data.user.role', 'customer')
            ->assertJsonPath('data.demo.recipient_name', 'Salma Adel');
        $token = $response->json('data.access_token');

        $accounts = $this->withToken($token)->getJson('/api/v1/accounts')->assertOk()->json('data');
        $this->assertCount(1, $accounts);
        // 25,000.00 − 1,250.50 + 3,400.00 − 800.00 + 1,500.00; recipient 12,000.00 + 1,250.50 − 3,400.00
        $this->assertSame('27849.50', $accounts[0]['balance']);
        $this->assertSame(5, $this->withToken($token)->getJson('/api/v1/transactions')->json('meta.total'));

        $recipient = Account::query()->where('reference', $response->json('data.demo.recipient_account'))->sole();
        $this->assertSame(985050, $recipient->fresh()->balance_minor);

        $second = $this->postJson('/api/v1/auth/demo')->assertCreated();
        $this->assertNotSame($response->json('data.user.id'), $second->json('data.user.id'));
    }

    public function test_sandbox_money_cannot_cross_into_real_accounts(): void
    {
        config(['demo.enabled' => true]);
        $token = $this->postJson('/api/v1/auth/demo')->json('data.access_token');
        $sandbox = Account::query()->whereHas('user', fn ($query) => $query->where('name', 'Demo visitor'))->sole();
        $real = Account::factory()->create();
        $real->user->forceFill(['email' => 'real@example.com'])->save();

        $this->withToken($token)->withHeader('Idempotency-Key', 'out')
            ->postJson('/api/v1/accounts/'.$sandbox->reference.'/transfers', ['amount' => '10.00', 'destination_account' => $real->reference])
            ->assertUnprocessable()->assertJsonValidationErrors('destination_account');

        $this->app['auth']->forgetGuards();
        $this->withToken($real->user->createToken('api')->plainTextToken)->withHeader('Idempotency-Key', 'deposit')
            ->postJson('/api/v1/accounts/'.$real->reference.'/deposits', ['amount' => '50.00'])->assertCreated();
        $this->withHeader('Idempotency-Key', 'in')
            ->postJson('/api/v1/accounts/'.$real->reference.'/transfers', ['amount' => '10.00', 'destination_account' => $sandbox->reference])
            ->assertUnprocessable()->assertJsonValidationErrors('destination_account');
    }

    public function test_expired_sandboxes_are_removed_whole_and_real_data_is_kept(): void
    {
        config(['demo.enabled' => true]);
        $this->travel(-25)->hours();
        $this->postJson('/api/v1/auth/demo')->assertCreated();
        $this->travelBack();
        $fresh = $this->postJson('/api/v1/auth/demo')->assertCreated()->json('data.user.id');
        $real = Account::factory()->create();

        // The second entry already pruned the expired sandbox; nothing is left to remove.
        $this->assertSame(0, app(DemoBankService::class)->prune());
        $this->assertSame(3, User::query()->count());
        $this->assertTrue(User::query()->whereKey($fresh)->exists());
        $this->assertTrue($real->fresh()->exists);
        $this->assertSame(1, User::query()->where('name', 'Demo visitor')->count());
        $this->assertSame(6, Transaction::query()->count());
    }
}
