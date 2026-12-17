#!/usr/bin/env bash

git pull --ff-only origin main
docker compose up -d --build app
curl https://kraveapp.date/api/health | jq
