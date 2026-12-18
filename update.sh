#!/usr/bin/env bash

git pull --ff-only origin main
docker compose up -d --build app
sleep 5
curl https://kraveapp.date/api/health | jq
