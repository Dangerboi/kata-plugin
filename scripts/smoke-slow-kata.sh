#!/bin/sh
# Kata as a loaded machine serves it: every call starts 25 ms late.
sleep 0.025
exec kata "$@"
