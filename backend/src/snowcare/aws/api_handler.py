"""AWS Lambda entry point for the HTTP API (Amazon API Gateway HTTP API -> Lambda)."""

import logging

from mangum import Mangum

from snowcare.api.app import app

logging.getLogger().setLevel(logging.INFO)
handler = Mangum(app, lifespan="off")
