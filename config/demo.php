<?php

return [
    // Public demo: visitors enter their own sandbox bank without signing up.
    'enabled' => (bool) env('DEMO_MODE', false),
    'lifetime_hours' => 24,
];
