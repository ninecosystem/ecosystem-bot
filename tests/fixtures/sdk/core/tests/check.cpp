#include <scale.hpp>
#include <unit.hpp>

int main() { return scaled_value(-1) == -unit && scaled_value(0) == 0 ? 0 : 1; }
