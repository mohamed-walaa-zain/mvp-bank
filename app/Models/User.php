<?php

namespace App\Models;

use App\Enums\UserRole;
use Database\Factories\UserFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Attributes\Hidden;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Illuminate\Notifications\Notifiable;
use Laravel\Sanctum\HasApiTokens;

#[Fillable(['name', 'email', 'password'])]
#[Hidden(['password', 'remember_token'])]
class User extends Authenticatable
{
    /** @use HasFactory<UserFactory> */
    use HasApiTokens, HasFactory, Notifiable;

    /** @var array<string, mixed> */
    protected $attributes = [
        'role' => UserRole::Customer->value,
    ];

    public function isAdmin(): bool
    {
        return $this->role === UserRole::Admin;
    }

    /** The public-demo sandbox this user belongs to, or null for a real user. */
    public function sandbox(): ?string
    {
        return preg_match('/^[a-z]+\.([a-z0-9]{16})@demo\.mvpbank\.invalid$/', $this->email ?? '', $match) ? $match[1] : null;
    }

    /** Real admins manage every account; a demo admin only the accounts in its own sandbox. */
    public function administers(?Account $account): bool
    {
        if (! $this->isAdmin() || $account === null) {
            return false;
        }

        return $this->sandbox() === null || $account->user->sandbox() === $this->sandbox();
    }

    /**
     * Limit an admin's account query to its sandbox when it is a demo admin.
     *
     * @param  Builder<Account>  $accounts
     */
    public function limitToSandbox(Builder $accounts): void
    {
        if ($sandbox = $this->sandbox()) {
            $accounts->whereHas('user', fn ($users) => $users->where('email', 'like', '%.'.$sandbox.'@demo.mvpbank.invalid'));
        }
    }

    /** @return HasMany<Account, $this> */
    public function accounts(): HasMany
    {
        return $this->hasMany(Account::class);
    }

    /** @return HasMany<Transaction, $this> */
    public function initiatedTransactions(): HasMany
    {
        return $this->hasMany(Transaction::class, 'initiated_by');
    }

    /**
     * Get the attributes that should be cast.
     *
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'email_verified_at' => 'datetime',
            'password' => 'hashed',
            'role' => UserRole::class,
        ];
    }
}
