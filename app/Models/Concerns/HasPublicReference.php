<?php

namespace App\Models\Concerns;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Support\Str;

/** Public UUID in `reference`: filled on creation, used in URLs, and a malformed one in a URL is a 404, not a database error. */
trait HasPublicReference
{
    use HasUuids;

    /** @return list<string> */
    public function uniqueIds(): array
    {
        return ['reference'];
    }

    /** Random rather than Laravel's time-ordered default, so a reference does not reveal when it was created. */
    public function newUniqueId(): string
    {
        return (string) Str::uuid();
    }

    public function getRouteKeyName(): string
    {
        return 'reference';
    }
}
