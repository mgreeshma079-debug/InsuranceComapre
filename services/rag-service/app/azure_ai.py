"""The Azure AI Foundry client now lives in the shared library (also used by claims-service).

Re-exported here so existing imports (`from .azure_ai import AzureAIClient`) keep working.
"""
from insure_common.azure_ai import RETRY_STATUSES, AzureAIClient, AzureAIError, AzureConfig  # noqa: F401
