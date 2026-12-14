<?php

namespace App\Services;

use App\Enums\TransactionType;
use App\Enums\UserRole;
use App\Models\Account;
use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

/**
 * Sandboxes for the public demo. Each visitor gets a customer with an EGP
 * account and a short history, plus a second customer to send money to.
 * Sandbox accounts can only move money between each other, so a whole
 * sandbox can be removed later without touching any real account's ledger.
 */
class DemoBankService
{
    public const DOMAIN = 'demo.mvpbank.invalid';

    public function __construct(private BankingService $banking) {}

    public static function isSandbox(Account $account): bool
    {
        return str_ends_with($account->user()->value('email') ?? '', '@'.self::DOMAIN);
    }

    /** @return array{User, Account, Account} entrant (the visitor, or the sandbox admin), visitor account, recipient account */
    public function open(bool $asAdmin = false): array
    {
        $this->prune();

        $sandbox = Str::lower(Str::random(16));
        $visitor = $this->customer('Demo visitor', 'visitor', $sandbox);
        $friend = $this->customer('Salma Adel', 'recipient', $sandbox);
        $account = $this->banking->openAccount($visitor, 'EGP');
        $friendAccount = $this->banking->openAccount($friend, 'EGP');

        // Oldest first; each step is a real operation through the banking service.
        $history = [
            [$visitor, $account, TransactionType::Deposit, '25000.00', null, 9],
            [$friend, $friendAccount, TransactionType::Deposit, '12000.00', null, 8],
            [$visitor, $account, TransactionType::Transfer, '1250.50', $friendAccount, 6],
            [$friend, $friendAccount, TransactionType::Transfer, '3400.00', $account, 4],
            [$visitor, $account, TransactionType::Withdrawal, '800.00', null, 2],
            [$visitor, $account, TransactionType::Deposit, '1500.00', null, 1],
        ];
        foreach ($history as [$user, $from, $type, $amount, $to, $daysAgo]) {
            $transaction = $this->banking->execute($user, $from, $type, $amount, (string) Str::uuid(), $to?->reference);
            // Seed data only: spread the sample history over the past days.
            DB::table('transactions')->where('id', $transaction->id)
                ->update(['created_at' => now()->subDays($daysAgo)->setTime(10 + $daysAgo, 15)]);
        }

        $entrant = $visitor;
        if ($asAdmin) {
            // Same sandbox suffix: this admin can see and freeze these two accounts and nothing else.
            $entrant = $this->customer('Demo admin', 'admin', $sandbox);
            $entrant->forceFill(['role' => UserRole::Admin])->save();
        }

        return [$entrant, $account->fresh('currency'), $friendAccount];
    }

    /** Remove sandboxes older than the demo lifetime, oldest first, in small batches. */
    public function prune(int $limit = 100): int
    {
        $users = User::query()->where('email', 'like', '%@'.self::DOMAIN)
            ->where('created_at', '<', now()->subHours((int) config('demo.lifetime_hours')))
            ->orderBy('id')->limit($limit)->pluck('id');
        if ($users->isEmpty()) {
            return 0;
        }

        DB::transaction(function () use ($users): void {
            $accounts = DB::table('accounts')->whereIn('user_id', $users)->pluck('id');
            // Query builder on purpose: the models refuse ledger deletes, which stays true for real accounts.
            DB::table('transactions')->whereIn('initiated_by', $users)
                ->orWhereIn('source_account_id', $accounts)
                ->orWhereIn('destination_account_id', $accounts)->delete();
            DB::table('account_status_changes')->whereIn('account_id', $accounts)->delete();
            DB::table('personal_access_tokens')->where('tokenable_type', (new User)->getMorphClass())
                ->whereIn('tokenable_id', $users)->delete();
            DB::table('accounts')->whereIn('id', $accounts)->delete();
            DB::table('users')->whereIn('id', $users)->delete();
        });

        return $users->count();
    }

    private function customer(string $name, string $kind, string $sandbox): User
    {
        return User::create([
            'name' => $name,
            'email' => $kind.'.'.$sandbox.'@'.self::DOMAIN,
            'password' => Hash::make(Str::random(40)),
        ]);
    }
}
