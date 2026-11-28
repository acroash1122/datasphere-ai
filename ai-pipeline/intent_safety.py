"""Reject explicit write requests before inference; SQL still needs AST validation.

This deliberately checks imperative requests, not words anywhere in a question:
"show deleted orders" and "count records with status 'delete'" remain analytics.
It is a UX guard, not a replacement for the validator or read-only transaction.
"""
import re


_WRITE_REQUEST = re.compile(
    r"^\s*(?:(?:please|can you|could you|would you|will you|i want you to|"
    r"i need you to)\s+)*"
    r"(?:(?:run|execute)\s+(?:the\s+)?(?:sql\s+)?)?"
    r"(?P<action>delete|remove|drop|truncate|insert|update|alter|grant|revoke)\b"
    r"|^\s*(?:please\s+)?create\s+(?:a\s+)?(?:table|database|schema|index|role|user)\b",
    re.IGNORECASE,
)


def write_request_reason(question: str):
    match = _WRITE_REQUEST.search(question or '')
    if not match:
        return None
    # "Update me on revenue" asks for information, not a database UPDATE.
    if match.group('action') and match.group('action').lower() == 'update':
        if re.match(r"\s+(?:me|us)\b", question[match.end():], re.IGNORECASE):
            return None
    return 'DataSphere supports read-only analysis. Requests to modify data or database permissions are blocked.'
