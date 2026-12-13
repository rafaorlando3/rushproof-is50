"""Guaranteed recovery of lost orders under an uncertain extra lot. Pure, standard library.

guarantee(donors, losses, earliest, latest, expiry_floor, quantity_floor, policy_days)
* donors, losses: same contract as dock_window: [[id, ISO ship day, units], ...], ids unique across both lists.
  The caller guarantees that the original lot is fully reserved to the donors and eligible on every day, so a
  freed donor unit can serve any loss. Ship days never move and no other order is touched.
* The extra lot is only known by formal lower bounds: it becomes available on some day A with
  earliest <= A <= latest, expires on some day E >= expiry_floor and holds Q >= quantity_floor units.
  quantity_floor may be 0. policy_days is the strict rule E > d + policy_days (use policy_days - 1 for the
  inclusive rule E >= d + policy_days).
Goal: recover ALL given losses with one plan fixed before the arrival is known.

Why the worst case decides, exactly. A unit of the extra lot fits day d when A <= d and E - d > policy. The worst
scenario W = (latest, expiry_floor, quantity_floor) is a possible scenario, and every other scenario accepts every
(order, day) that W accepts and has at least as many units. 1) If W has a plan, that same plan (same direct losses,
same donor swaps) is valid in every scenario: one common decision, nothing to adapt after the arrival is known.
2) If W has no plan, no policy, adaptive or not, covers all losses when W happens. So the guarantee holds iff W is
feasible, and the check is dock_window's planned view on W. Not a sufficient bound: an exact equivalence.

Stress: when feasible, the same check is repeated with one unit less and with one day later, to show how close the
guarantee is to breaking. The result never validates stock, receipt or expiry and never allows release.
Refusals raise GuaranteeRefused (a DockRefused) with the cause.
"""
from datetime import timedelta

from rushproof.dock_window import DockRefused, _plan, _records
from rushproof.receipt_window import MAX_POLICY_DAYS, WindowRefused, _day, _positive

__all__ = ["guarantee", "GuaranteeRefused", "MAX_QUANTITY_FLOOR", "MAX_WINDOW_DAYS"]
MAX_QUANTITY_FLOOR = 10_000_000
MAX_WINDOW_DAYS = 3650


class GuaranteeRefused(DockRefused):
    """Invalid input. The message names the cause."""


def _check(dn, ls, arrival, expiry, quantity, policy):
    return _plan(dn, ls, arrival, expiry, quantity, policy)       # dock_window's planned view, same rule


def guarantee(donors, losses, earliest, latest, expiry_floor, quantity_floor, policy_days):
    seen = set()
    try:
        dn = _records(donors, "donors", seen)
        ls = _records(losses, "losses", seen)
        first = _day(earliest, "earliest")
        last = _day(latest, "latest")
        expiry = _day(expiry_floor, "expiry_floor")
        quantity = _positive(quantity_floor, "quantity_floor", zero=True)
        policy = _positive(policy_days, "policy_days", zero=True)
    except DockRefused as exc:
        raise GuaranteeRefused(str(exc)) from None
    except WindowRefused as exc:
        raise GuaranteeRefused(str(exc)) from None
    if not ls:
        raise GuaranteeRefused("losses must name at least one order to recover")
    if last < first:
        raise GuaranteeRefused(f"latest {latest} is before earliest {earliest}")
    if (last - first).days > MAX_WINDOW_DAYS:
        raise GuaranteeRefused(f"arrival window longer than {MAX_WINDOW_DAYS} days")
    if quantity > MAX_QUANTITY_FLOOR:
        raise GuaranteeRefused(f"quantity_floor above {MAX_QUANTITY_FLOOR}")
    if policy > MAX_POLICY_DAYS:
        raise GuaranteeRefused(f"policy_days above {MAX_POLICY_DAYS}")

    worst = _check(dn, ls, last, expiry, quantity, policy)
    needed = worst["units_needed"]
    capacity = worst["eligible_donor_units"]
    witness = {"arrival": latest, "expiry": expiry_floor, "quantity": quantity}
    if worst["feasible"]:
        direct = sum(q for _, q in worst["direct"])
        reason = (f"worst case arrival {latest}, expiry {expiry_floor}, {quantity} units covers {needed} units: "
                  f"{direct} direct, {worst['units_moved']} freed from eligible donors holding {capacity}")
        # Feasible implies some unit fits a day d >= latest with expiry > d, so latest + 1 day exists.
        stress = {
            "one_unit_short": _check(dn, ls, last, expiry, quantity - 1, policy)["feasible"],
            "one_day_late": _check(dn, ls, last + timedelta(days=1), expiry, quantity, policy)["feasible"],
        }
        plan = worst
    else:
        reason = f"worst case arrival {latest}, expiry {expiry_floor}, {quantity} units: {worst['reason']}"
        stress, plan = None, None
    return {"feasible": worst["feasible"], "needed": needed, "reason": reason, "capacity": capacity, "plan": plan,
            "worst_case": witness, "stress": stress, "simulation_only": True, "release_allowed": False}
