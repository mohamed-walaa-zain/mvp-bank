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

    public function test_demo_admin_manages_only_its_own_sandbox(): void
    {
        config(['demo.enabled' => true]);
        $other = $this->postJson('/api/v1/auth/demo')->assertCreated()->json('data.user.id');
        $otherAccount = Account::query()->whereHas('user', fn ($query) => $query->whereKey($other))->sole();
        $real = Account::factory()->create();

        $response = $this->postJson('/api/v1/auth/demo', ['role' => 'admin'])->assertCreated()
            ->assertJsonPath('data.user.role', 'admin')->assertJsonMissingPath('data.demo');
        $this->withToken($response->json('data.access_token'));

        $accounts = collect($this->getJson('/api/v1/accounts')->assertOk()->json('data'));
        $this->assertCount(2, $accounts);
        $this->assertNotContains($otherAccount->reference, $accounts->pluck('reference'));
        $this->assertNotContains($real->reference, $accounts->pluck('reference'));
        $this->assertSame(6, $this->getJson('/api/v1/transactions')->json('meta.total'));

        $own = $accounts->first()['reference'];
        $this->postJson('/api/v1/admin/accounts/'.$own.'/freeze', ['reason' => 'Demo check'])->assertOk()->assertJsonPath('data.status', 'frozen');
        $this->getJson('/api/v1/admin/accounts/'.$own.'/status-changes')->assertOk()->assertJsonCount(1, 'data');

        foreach ([$otherAccount, $real] as $outside) {
            $this->getJson('/api/v1/accounts/'.$outside->reference)->assertNotFound();
            $this->postJson('/api/v1/admin/accounts/'.$outside->reference.'/freeze', ['reason' => 'Not mine'])->assertNotFound();
            $this->getJson('/api/v1/admin/accounts/'.$outside->reference.'/status-changes')->assertNotFound();
            $this->assertSame('active', $outside->fresh()->status->value);
        }
        $outsideTransaction = Transaction::query()->where('source_account_id', $otherAccount->id)
            ->orWhere('destination_account_id', $otherAccount->id)->value('id');
        $this->getJson('/api/v1/transactions/'.$outsideTransaction)->assertNotFound();
    }

    public function test_demo_role_is_validated_and_real_admins_still_see_every_account(): void
    {
        config(['demo.enabled' => true]);
        $this->postJson('/api/v1/auth/demo', ['role' => 'owner'])->assertUnprocessable()->assertJsonValidationErrors('role');
        $this->postJson('/api/v1/auth/demo')->assertCreated();
        $this->postJson('/api/v1/auth/register', [
            'name' => 'Sneaky', 'email' => 'admin.abcdefghijklmnop@demo.mvpbank.invalid',
            'password' => 'a-long-password-1', 'password_confirmation' => 'a-long-password-1',
        ])->assertUnprocessable()->assertJsonValidationErrors('email');

        $admin = User::factory()->create();
        $admin->forceFill(['role' => 'admin'])->save();
        $this->app['auth']->forgetGuards();
        $this->withToken($admin->createToken('api')->plainTextToken)
            ->getJson('/api/v1/accounts')->assertOk()->assertJsonCount(2, 'data');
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
