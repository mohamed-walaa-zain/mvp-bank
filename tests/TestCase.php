<?php

namespace Tests;

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Testing\TestCase as BaseTestCase;
use RuntimeException;

abstract class TestCase extends BaseTestCase
{
    protected $seed = true;

    public function createApplication(): Application
    {
        $app = parent::createApplication();

        $driver = $app['config']->get('database.default');
        $connection = $app['config']->get("database.connections.{$driver}", []);

        if ($app->configurationIsCached()
            || ! in_array($driver, ['mysql', 'pgsql'], true)
            || ($connection['database'] ?? null) !== 'mvp_bank_test'
            || ! empty($connection['url'])
            || ! empty($connection['direct'])) {
            throw new RuntimeException('Tests require uncached configuration and the dedicated mvp_bank_test MySQL or PostgreSQL database without URL or direct overrides.');
        }

        return $app;
    }
}
