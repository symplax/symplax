# The PHP image every Laravel build starts from: Apache, the extensions Laravel
# apps use, the Redis extension and Composer, already compiled.
#
# Compiling these took several minutes on every first build of a Laravel app
# (intl and gd are the slow ones). Tagged php-<version>-laravel in
# symplax-base-images; rebuild with ./build-php-laravel.sh when the list changes.
ARG ECR
ARG PHP
FROM ${ECR}:php-${PHP}-apache
RUN apt-get update && apt-get install -y --no-install-recommends git unzip libzip-dev libpq-dev libicu-dev libpng-dev libjpeg62-turbo-dev libfreetype6-dev && rm -rf /var/lib/apt/lists/*
RUN docker-php-ext-configure gd --with-freetype --with-jpeg && docker-php-ext-install -j$(nproc) pdo_mysql pdo_pgsql bcmath zip intl pcntl opcache gd exif
RUN pecl install redis && docker-php-ext-enable redis && rm -rf /tmp/pear
RUN curl -sS https://getcomposer.org/installer | php -- --install-dir=/usr/local/bin --filename=composer
