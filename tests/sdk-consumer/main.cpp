#include <scale.hpp>
#include <unit.hpp>

static_assert(unit == 21);

int main() { return scaled_value(2) == 42 ? 0 : 1; }
