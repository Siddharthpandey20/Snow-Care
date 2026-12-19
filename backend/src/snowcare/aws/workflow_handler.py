"""AWS Lambda entry point for AWS Step Functions comparison tasks."""

import logging

from snowcare.workflow import handle_task

logging.getLogger().setLevel(logging.INFO)


def handler(event, _context):
    return handle_task(event)
